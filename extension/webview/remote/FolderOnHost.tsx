// The folder of a desktop session in its header (docs/extension.md section 15.4): the folder on
// one line (home as ~, the middle as … when long, the whole path in its title) and the machine
// as a chip with the desktop icon, in the order of the language (`~/code/x on desktop`,
// `데스크톱의 ~/code/x`).
import { t } from "../l10n";
import { shortFolder } from "./presentation";

export function FolderOnHost({ folder, host }: { folder: string; host: string }) {
  const pieces = t("remote.folderOnHost", { folder: "{folder}", host: "{host}" }).split(
    /(\{folder\}|\{host\})/,
  );
  return (
    <span className="rm-folder-on-host">
      {pieces.map((piece, index) =>
        piece === "{folder}" ? (
          <span key={index} className="rm-folder" title={folder}>
            {shortFolder(folder)}
          </span>
        ) : piece === "{host}" ? (
          <span key={index} className="rm-host-chip">
            <span className="codicon codicon-device-desktop" aria-hidden="true" />
            {host}
          </span>
        ) : (
          piece && (
            <span key={index} className="rm-folder-words">
              {piece}
            </span>
          )
        ),
      )}
    </span>
  );
}
