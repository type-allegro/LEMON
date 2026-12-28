// Reads and changes the resources of a Windows program: its icon, its version, its manifest
// (docs/desktop.md section 18.3). The formats are those of Microsoft's "PE Format" and "Version
// Information" documents. Only 64-bit programs, which are all that LEMON has.

export const TYPE = { icon: 3, groupIcon: 14, version: 16, manifest: 24 };
/** English (United States): the language of resources that are the same in every language. */
const ENGLISH = 0x0409;
const UNICODE = 0x04b0;
const RESOURCES = 2;
const SECURITY = 4;
const RELOCATIONS = 5;
/** IMAGE_SCN_MEM_DISCARDABLE: relocations and debug information, which no address points into. */
const DISCARDABLE = 0x02000000;
/** IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ */
const READ_ONLY_DATA = 0x40000040;

const up = (value, step) => Math.ceil(value / step) * step;
const pad = (bytes, step) =>
  bytes.length % step ? Buffer.concat([bytes, Buffer.alloc(step - (bytes.length % step))]) : bytes;

/** The headers of a program, as far as they matter here. */
function headers(file) {
  const pe =
    file.length > 0x40 && file.toString("latin1", 0, 2) === "MZ" ? file.readUInt32LE(0x3c) : 0;
  if (!pe || file.toString("latin1", pe, pe + 4) !== "PE\0\0")
    throw new Error("not a Windows program");
  const optional = pe + 24;
  if (file.readUInt16LE(optional) !== 0x20b) throw new Error("not a 64-bit Windows program");
  const table = optional + file.readUInt16LE(pe + 20);
  const sections = Array.from({ length: file.readUInt16LE(pe + 6) }, (_, i) => {
    const at = table + 40 * i;
    return {
      at,
      name: file.toString("latin1", at, at + 8).replace(/\0+$/, ""),
      size: file.readUInt32LE(at + 8),
      address: file.readUInt32LE(at + 12),
      rawSize: file.readUInt32LE(at + 16),
      raw: file.readUInt32LE(at + 20),
      flags: file.readUInt32LE(at + 36),
    };
  });
  return {
    pe,
    optional,
    table,
    sections,
    sectionStep: file.readUInt32LE(optional + 32),
    fileStep: file.readUInt32LE(optional + 36),
    headerSize: file.readUInt32LE(optional + 60),
    directory: (index) => optional + 112 + 8 * index,
  };
}

// ---- the tree of resources ---------------------------------------------------------------------

/** Every resource: [{ type, name, language, codePage, data }]. A type and a name are a number or a text. */
export function readResources(file) {
  const { sections, directory } = headers(file);
  const address = file.readUInt32LE(directory(RESOURCES));
  if (!address) return [];
  const home = sections.find((s) => address >= s.address && address < s.address + s.rawSize);
  if (!home) throw new Error("the resources lie in no section");
  const base = home.raw + address - home.address;
  const label = (value) => {
    if (value < 0x80000000) return value;
    const at = base + value - 0x80000000;
    return file.toString("utf16le", at + 2, at + 2 + 2 * file.readUInt16LE(at));
  };
  const entries = (offset) => {
    const at = base + offset;
    const count = file.readUInt16LE(at + 12) + file.readUInt16LE(at + 14);
    return Array.from({ length: count }, (_, i) => ({
      label: label(file.readUInt32LE(at + 16 + 8 * i)),
      // The highest bit says that a folder follows; the depth says it here.
      offset: file.readUInt32LE(at + 20 + 8 * i) % 0x80000000,
    }));
  };
  const found = [];
  for (const type of entries(0))
    for (const name of entries(type.offset))
      for (const language of entries(name.offset)) {
        const at = base + language.offset;
        const start = home.raw + file.readUInt32LE(at) - home.address;
        found.push({
          type: type.label,
          name: name.label,
          language: language.label,
          codePage: file.readUInt32LE(at + 8),
          data: Buffer.from(file.subarray(start, start + file.readUInt32LE(at + 4))),
        });
      }
  return found;
}

/** Texts before numbers, both rising: Windows searches the lists by halves. */
function byLabel(a, b) {
  if (typeof a !== typeof b) return typeof a === "string" ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function grouped(list, key) {
  const groups = new Map();
  for (const item of list) groups.set(item[key], [...(groups.get(item[key]) ?? []), item]);
  return [...groups].sort(([a], [b]) => byLabel(a, b));
}

/** The bytes of a resource section that will lie at `address`. */
function resourceSection(resources, address) {
  // The folders come first, then the places of the data, the texts and the data itself.
  const folders = [];
  const leaves = [];
  const build = (list, [key, ...rest]) => {
    const folder = { entries: [], offset: 0 };
    folders.push(folder);
    for (const [label, items] of grouped(list, key)) {
      if (!rest.length && items.length > 1) throw new Error("two resources of one name");
      const below = rest.length ? build(items, rest) : { leaf: items[0], offset: 0 };
      if (!rest.length) leaves.push(below);
      folder.entries.push({ label, below });
    }
    return folder;
  };
  build(resources, ["type", "name", "language"]);
  let offset = 0;
  for (const folder of folders) {
    folder.offset = offset;
    offset += 16 + 8 * folder.entries.length;
  }
  for (const leaf of leaves) {
    leaf.offset = offset;
    offset += 16;
  }
  const texts = new Map();
  for (const { label } of folders.flatMap((folder) => folder.entries))
    if (typeof label === "string" && !texts.has(label)) {
      texts.set(label, offset);
      offset += 2 + 2 * label.length;
    }
  for (const leaf of leaves) {
    leaf.data = up(offset, 8);
    offset = leaf.data + leaf.leaf.data.length;
  }
  const out = Buffer.alloc(offset);
  for (const { entries, offset: at } of folders) {
    const named = entries.filter(({ label }) => typeof label === "string").length;
    out.writeUInt16LE(named, at + 12);
    out.writeUInt16LE(entries.length - named, at + 14);
    entries.forEach(({ label, below }, i) => {
      const text = typeof label === "string";
      out.writeUInt32LE(text ? 0x80000000 + texts.get(label) : label, at + 16 + 8 * i);
      out.writeUInt32LE((below.leaf ? 0 : 0x80000000) + below.offset, at + 20 + 8 * i);
    });
  }
  for (const [text, at] of texts) {
    out.writeUInt16LE(text.length, at);
    out.write(text, at + 2, "utf16le");
  }
  for (const { leaf, offset: at, data } of leaves) {
    out.writeUInt32LE(address + data, at);
    out.writeUInt32LE(leaf.data.length, at + 4);
    out.writeUInt32LE(leaf.codePage, at + 8);
    leaf.data.copy(out, data);
  }
  return out;
}

/**
 * The program with these resources and no others. The section of the resources becomes longer or
 * shorter, and what lies behind it moves: only sections that no address of the program points into.
 */
export function writeResources(file, resources) {
  const head = headers(file);
  const { sections, sectionStep, fileStep, directory } = head;
  if (file.readUInt32LE(directory(SECURITY))) throw new Error("a signed program cannot be changed");
  const address = file.readUInt32LE(directory(RESOURCES));
  const index = address ? sections.findIndex((s) => s.address === address) : sections.length;
  if (index < 0) throw new Error("the resources share a section");
  const behind = sections.slice(index + 1);
  const fixed = behind.find((s) => !(s.flags & DISCARDABLE));
  if (fixed) throw new Error(`the section ${fixed.name} behind the resources cannot move`);

  const front = Buffer.from(file.subarray(0, head.headerSize));
  const last = sections[index - 1];
  const own = sections[index] ?? {
    at: head.table + 40 * sections.length,
    address: up(last.address + Math.max(last.size, last.rawSize), sectionStep),
    raw: up(last.raw + last.rawSize, fileStep),
    rawSize: 0,
  };
  if (!sections[index]) {
    const free =
      own.at + 40 <= head.headerSize && front.subarray(own.at, own.at + 40).every((b) => !b);
    if (!free) throw new Error("the program has no room for a section of resources");
    front.write(".rsrc", own.at, "latin1");
    front.writeUInt32LE(own.address, own.at + 12);
    front.writeUInt32LE(own.raw, own.at + 20);
    front.writeUInt32LE(READ_ONLY_DATA, own.at + 36);
    front.writeUInt16LE(sections.length + 1, head.pe + 6);
  }
  const body = resourceSection(resources, own.address);
  const parts = [pad(body, fileStep)];
  front.writeUInt32LE(body.length, own.at + 8);
  front.writeUInt32LE(parts[0].length, own.at + 16);
  front.writeUInt32LE(own.address, directory(RESOURCES));
  front.writeUInt32LE(body.length, directory(RESOURCES) + 4);

  let nextAddress = up(own.address + body.length, sectionStep);
  let nextRaw = own.raw + parts[0].length;
  for (const section of behind) {
    front.writeUInt32LE(nextAddress, section.at + 12);
    front.writeUInt32LE(nextRaw, section.at + 20);
    if (file.readUInt32LE(directory(RELOCATIONS)) === section.address)
      front.writeUInt32LE(nextAddress, directory(RELOCATIONS));
    parts.push(file.subarray(section.raw, section.raw + section.rawSize));
    nextAddress = up(nextAddress + Math.max(section.size, section.rawSize), sectionStep);
    nextRaw += section.rawSize;
  }
  // What follows the last section: the list of symbols of a program that was not stripped.
  const end = Math.max(own.raw + own.rawSize, ...behind.map((s) => s.raw + s.rawSize));
  const symbols = file.readUInt32LE(head.pe + 12);
  if (symbols >= end) front.writeUInt32LE(symbols + nextRaw - end, head.pe + 12);
  parts.push(file.subarray(end));

  const grown = parts[0].length - own.rawSize;
  front.writeUInt32LE(file.readUInt32LE(head.optional + 8) + grown, head.optional + 8);
  front.writeUInt32LE(nextAddress, head.optional + 56);
  // No checksum: only drivers need one.
  front.writeUInt32LE(0, head.optional + 64);
  return Buffer.concat([front, file.subarray(head.headerSize, own.raw), ...parts]);
}

// ---- icon and version --------------------------------------------------------------------------

/** The pictures of an .ico file: [{ head, data }], where `head` are the 12 bytes both formats share. */
function pictures(ico) {
  return Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const at = 6 + 16 * i;
    const start = ico.readUInt32LE(at + 12);
    return {
      head: ico.subarray(at, at + 12),
      data: Buffer.from(ico.subarray(start, start + ico.readUInt32LE(at + 8))),
    };
  });
}

/** The numbers of the pictures that an icon group names. */
const members = (group) =>
  Array.from({ length: group.readUInt16LE(4) }, (_, i) => group.readUInt16LE(6 + 14 * i + 12));

/** Replaces the icon of the program, under the name its own code uses, and leaves other icons. */
function withIcon(resources, ico) {
  const old = resources
    .filter(({ type }) => type === TYPE.groupIcon)
    .sort((a, b) => byLabel(a.name, b.name))[0];
  const gone = new Set(old ? members(old.data) : []);
  const kept = resources.filter(
    (item) => item !== old && !(item.type === TYPE.icon && gone.has(item.name)),
  );
  const taken = new Set(kept.filter(({ type }) => type === TYPE.icon).map(({ name }) => name));
  const language = old?.language ?? ENGLISH;
  const images = pictures(ico);
  const group = Buffer.alloc(6 + 14 * images.length);
  group.writeUInt16LE(1, 2);
  group.writeUInt16LE(images.length, 4);
  let number = 0;
  images.forEach(({ head, data }, i) => {
    do number++;
    while (taken.has(number));
    head.copy(group, 6 + 14 * i);
    group.writeUInt16LE(number, 6 + 14 * i + 12);
    kept.push({ type: TYPE.icon, name: number, language, codePage: 0, data });
  });
  kept.push({ type: TYPE.groupIcon, name: old?.name ?? 1, language, codePage: 0, data: group });
  return kept;
}

/** One block of version information: a name, a value and the blocks below it. */
function block(key, { value = Buffer.alloc(0), text = false, below = [] } = {}) {
  const head = pad(Buffer.concat([Buffer.alloc(6), Buffer.from(key + "\0", "utf16le")]), 4);
  const parts = [head, below.length ? pad(value, 4) : value];
  below.forEach((part, i) => parts.push(i < below.length - 1 ? pad(part, 4) : part));
  const whole = Buffer.concat(parts);
  whole.writeUInt16LE(whole.length, 0);
  whole.writeUInt16LE(text ? value.length / 2 : value.length, 2);
  whole.writeUInt16LE(text ? 1 : 0, 4);
  return whole;
}

/** A VERSIONINFO resource. `version` is a semantic version, `texts` the names Windows shows. */
function versionInfo(version, texts) {
  const [numbers, early] = version.split("+")[0].split(/-(.*)/);
  const [major, minor, patch] = numbers.split(".").map(Number);
  const fixed = Buffer.alloc(52);
  fixed.writeUInt32LE(0xfeef04bd, 0);
  fixed.writeUInt32LE(0x00010000, 4);
  for (const at of [8, 16]) {
    fixed.writeUInt32LE(major * 0x10000 + minor, at);
    fixed.writeUInt32LE(patch * 0x10000, at + 4);
  }
  fixed.writeUInt32LE(0x3f, 24);
  // VS_FF_PRERELEASE, then "Windows NT" and "a program".
  fixed.writeUInt32LE(early ? 2 : 0, 28);
  fixed.writeUInt32LE(0x00040004, 32);
  fixed.writeUInt32LE(1, 36);
  const language = Buffer.alloc(4);
  language.writeUInt16LE(ENGLISH, 0);
  language.writeUInt16LE(UNICODE, 2);
  const table = block("040904B0", {
    text: true,
    below: Object.entries(texts).map(([key, value]) =>
      block(key, { value: Buffer.from(value + "\0", "utf16le"), text: true }),
    ),
  });
  return block("VS_VERSION_INFO", {
    value: fixed,
    below: [
      block("StringFileInfo", { text: true, below: [table] }),
      block("VarFileInfo", { text: true, below: [block("Translation", { value: language })] }),
    ],
  });
}

/** The texts of a VERSIONINFO resource, and its version as four numbers. */
export function readVersion(data) {
  const texts = {};
  let numbers = null;
  const walk = (start, end) => {
    for (let at = start; at + 6 < end;) {
      const length = data.readUInt16LE(at);
      if (!length) return;
      const size = data.readUInt16LE(at + 2) * (data.readUInt16LE(at + 4) ? 2 : 1);
      let after = at + 6;
      while (data.readUInt16LE(after)) after += 2;
      const key = data.toString("utf16le", at + 6, after);
      const value = up(after + 2, 4);
      if (key === "VS_VERSION_INFO")
        numbers = [10, 8, 14, 12].map((offset) => data.readUInt16LE(value + offset)).join(".");
      if (key === "VS_VERSION_INFO" || key === "StringFileInfo" || /^[0-9a-f]{8}$/i.test(key))
        walk(up(value + size, 4), at + length);
      else if (key !== "VarFileInfo")
        texts[key] = data.toString("utf16le", value, value + size).replace(/\0+$/, "");
      at = up(at + length, 4);
    }
  };
  walk(0, data.length);
  return { numbers, texts };
}

/**
 * The program with the name, the version and the maker of LEMON, and with an icon and a manifest
 * when they are given. Everything else it holds, as Chromium's pointers and texts, stays. `time`, in
 * seconds, takes the place of the time at which the linker ran, which no two builds share.
 */
export function brand(
  file,
  { ico, manifest, version, name, maker, copyright, description, original, time },
) {
  const one = (type, data) => ({ type, name: 1, language: ENGLISH, codePage: 0, data });
  const replaced = new Set([TYPE.version, ...(manifest ? [TYPE.manifest] : [])]);
  const others = readResources(file).filter(({ type }) => !replaced.has(type));
  const program = writeResources(file, [
    ...(ico ? withIcon(others, ico) : others),
    one(
      TYPE.version,
      versionInfo(version, {
        CompanyName: maker,
        FileDescription: description,
        FileVersion: version,
        InternalName: original.replace(/\.exe$/, ""),
        LegalCopyright: copyright,
        OriginalFilename: original,
        ProductName: name,
        ProductVersion: version,
      }),
    ),
    ...(manifest ? [one(TYPE.manifest, Buffer.from(manifest, "utf8"))] : []),
  ]);
  if (time !== undefined) program.writeUInt32LE(time, headers(program).pe + 8);
  return program;
}
