// The depot: a project that has nothing to do with photos, built by hand from the Blank template.
// Two docks hold three parcels. A matcher groups them, a shelf shows the groups and a check watches
// for double counts. Every step is a keyboard or pointer action in the real window.
import { addCase, addField, addItem, addNode, connect, createProject, select } from "./ui.mjs";

export const depot = {
  project: { name: "Depot", goal: "Count every parcel once, whichever dock it came through." },
  north: "Dock North",
  south: "Dock South",
  matcher: "Parcel Matcher",
  shelf: "Parcel Shelf",
  check: "Double Count Check",
  items: [
    { id: "parcel-1", dock: "north", bucket: "north", key: "PK-100", variant: "box" },
    { id: "parcel-2", dock: "north", bucket: "north", key: "PK-101", variant: "crate" },
    { id: "parcel-3", dock: "south", bucket: "south", key: "PK-100", variant: "crate" },
  ],
  decision: { field: "preview", value: "box", reason: "Boxes are easier to count." },
  assumption: {
    field: "partition",
    value: "key",
    reason: "Parcel numbers are unique across docks.",
  },
  guard: {
    field: "limit",
    value: "Never delete a parcel.",
    reason: "The depot keeps every record.",
  },
  groupsCase: "One parcel counted twice",
  collisionCase: "No double count",
};

/**
 * Build the depot from the Blank template with the Graph menu, the Inspector and the Tests panel.
 * With `partition: false` nobody writes down how parcels are compared: the matcher then has no
 * partition record and the engine uses its default.
 */
export async function buildDepot(page, { partition = true } = {}) {
  const project = await createProject(page, { template: "Blank", ...depot.project });
  await addNode(page, "Source", depot.north, "Parcels counted at the north dock");
  await addItem(page, { id: depot.items[0].id, ...depot.items[0] });
  await addItem(page, { id: depot.items[1].id, ...depot.items[1] });
  await addNode(page, "Source", depot.south, "Parcels counted at the south dock");
  await addItem(page, { id: depot.items[2].id, ...depot.items[2] });
  await addNode(page, "Resolver", depot.matcher, "Decide which parcels are the same parcel");
  await addNode(page, "Gallery", depot.shelf, "One tile for each distinct parcel");
  await addNode(page, "Check", depot.check, "Flag parcels that two docks both counted");

  // The four cables.
  await select(page, depot.north);
  await connect(page, "items", depot.matcher + " · in0");
  await select(page, depot.south);
  await connect(page, "items", depot.matcher + " · in1");
  await select(page, depot.matcher);
  await connect(page, "groups", depot.shelf + " · groups");
  await connect(page, "issues", depot.check + " · issues");

  // A decision, an assumption and a guard on the matcher.
  await addField(page, { ...depot.decision, kind: "Decision" });
  if (partition) await addField(page, { ...depot.assumption, kind: "Assumption" });
  await addField(page, { ...depot.guard, kind: "Guard" });

  // Two cases that fail at first: parcels 1 and 3 share a number, so one group (not two) forms
  // and one collision (not none) is reported.
  await addCase(page, {
    title: depot.groupsCase,
    assertion: "Groups",
    resolver: depot.matcher,
    inputs: ["parcel-1", "parcel-3"],
    expected: "2",
  });
  await addCase(page, {
    title: depot.collisionCase,
    assertion: "Collisions",
    resolver: depot.matcher,
    inputs: ["parcel-1", "parcel-3"],
    expected: "0",
  });
  return project;
}
