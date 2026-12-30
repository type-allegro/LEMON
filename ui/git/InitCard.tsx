import { useId, type ReactNode } from "react";
import { Checkbox } from "../base/Switches.tsx";
import { Cut } from "../base/Tooltip.tsx";
import { KitButton, KitIcon, LOOK, type Look } from "../kit/index.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { sizeText } from "../settings/records/sizes.ts";
import { useFirst } from "./first.ts";
import { partOf, Phrase, Quiet, Refused, Unread, useFollow } from "./parts.tsx";
import { WhoFields } from "./who.tsx";

export interface InitCardProps {
  /** The folder of the project. */
  root: string;
  look: Look;
  /** False where another part of the same card has the dark button. */
  isMain?: boolean;
  /** The repository has its first commit now, this one. It is not called once the card is gone. */
  onDone: (commit: string) => void;
}

const COMMAND = "git init";
const IGNORE = ".gitignore";

/**
 * Makes the repository a folder does not have, and its first commit. The card is the question: it says
 * all that happens before the press.
 */
export const InitCard = (props: InitCardProps) => <Card key={props.root} {...props} />;

function Card({ root, look: face, isMain = true, onDone }: InitCardProps) {
  useLanguage();
  const card = useFirst(root, onDone);
  const { asked, look, taken, kept, keep, who, made, isEmpty, busy, off, refused, press } = card;
  const leave = useId();
  const follow = useFollow<HTMLDivElement>(made ? "made" : "asks");
  const row = (name: string, about: ReactNode) => (
    <li key={name}>
      <Checkbox on={!kept.has(name)} off={busy} onChange={(on) => keep(name, !on)}>
        <Cut>
          <code>{name}</code>
        </Cut>
        <small>{about}</small>
      </Checkbox>
    </li>
  );
  return (
    <div
      {...follow}
      className={partOf(LOOK[face], "git-init")}
      role="group"
      aria-label={t("git.init")}
      data-git="init"
    >
      {made ? (
        <p className="git-said">
          <KitIcon name="check" size={14} />
          <span>
            <Phrase
              text={isEmpty ? "git.init.done.empty" : "git.init.done.first"}
              args={{ count: made.files }}
              code={{ branch: made.branch }}
            />
          </span>
        </p>
      ) : look === null || taken === null ? (
        asked.problem ? (
          <Unread {...asked} problem={asked.problem} />
        ) : (
          <Quiet />
        )
      ) : (
        <>
          <p>
            <Phrase
              text={isEmpty ? "git.init.empty" : "git.init.first"}
              args={{
                count: taken.files,
                size: taken.isMost
                  ? t("git.init.most", { size: sizeText(taken.bytes) })
                  : sizeText(taken.bytes),
              }}
              code={{ command: COMMAND }}
            />
          </p>
          {look.folders.length + look.secrets.length > 0 && (
            <div className="git-leave" role="group" aria-labelledby={leave}>
              <b id={leave}>{t("git.init.leave")}</b>
              <ul>
                {look.folders.map(({ name, files }) => row(name, t("git.files", { count: files })))}
                {look.secrets.map((path) => row(path, t("git.init.secret")))}
              </ul>
              <p className="git-note">
                <Phrase text="git.init.ignore" code={{ file: IGNORE }} />
              </p>
            </div>
          )}
          {who.isAsked && <WhoFields who={who} busy={busy} onSend={() => void press()} />}
          {refused !== null && <Refused why={refused} />}
          {taken.over > 0 ? (
            <p className="git-over" role="status">
              {t("git.init.over", { count: taken.over, most: look.most })}
            </p>
          ) : (
            <div className="git-buttons">
              <KitButton
                kind={isMain ? "dark" : "plain"}
                off={off}
                // Why it is off, for a person who hears it: the note at the two fields (15.3).
                aria-description={who.isMissing ? t("git.who") : undefined}
                aria-busy={busy || undefined}
                aria-disabled={busy || undefined}
                onClick={() => void press()}
              >
                {t(busy ? "git.init.busy" : "git.init")}
              </KitButton>
            </div>
          )}
        </>
      )}
    </div>
  );
}
