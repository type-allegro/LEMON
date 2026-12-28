// The plans that were replaced or finished (docs/desktop.md section 12.9). They are there to be read:
// nothing in them can be changed. The box and its two columns are those of the settings.
import { useState } from "react";
import type { Feature, Plan, PlanStep } from "../../../shared/plan.ts";
import {
  Dialog,
  Icon,
  Lines,
  List,
  ListRow,
  ProgressBar,
  Section,
  type IconName,
} from "../../base/index.ts";
import { fell } from "../../common/fell.ts";
import { formatNumber, t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useCommand } from "../../state/keys.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useView } from "../../state/view.ts";
import { closeDialog, openDialog, usePro } from "../state.ts";
import { earlierOf } from "./older.ts";
import { useWhen } from "./Said.tsx";
import "../../settings/settings.css";

const share = (percent: number) => formatNumber(percent / 100, { style: "percent" });
/** How far it came and how it ended. One without a step that counts has no percentage (8.3). */
const endOf = ({ state, percent }: Plan): string[] =>
  percent.total > 0
    ? [
        share(percent.value),
        t(state === "done" ? "decisions.plans.done" : "decisions.plans.replaced"),
      ]
    : [t("lite.head.noSteps")];

const ICONS: Record<PlanStep["state"], IconName> = {
  ...{ todo: "radio", doing: "radioon", done: "check", dropped: "x" },
};

/**
 * Nobody waits for an answer in a plan of the past. How far a step came is the part the percentage
 * counts (8.4): that of its tasks, else what its agent said.
 */
const stepState = ({ state, share: said, tasks, part }: PlanStep) =>
  state === "doing" && (said !== null || tasks.length > 0)
    ? t("lite.state.share", { part })
    : t(`lite.state.${state}`);

const Steps = ({ feature, steps }: { feature: Feature; steps: readonly PlanStep[] }) => (
  <Section title={feature.name} end={share(feature.percent)}>
    <Lines
      rows={steps.map((step) => ({
        id: step.id,
        start: <Icon name={ICONS[step.state]} size={13} weight={2} />,
        text: (
          <>
            {step.name}
            {step.reason && <small>{step.reason.text}</small>}
          </>
        ),
        end: stepState(step),
      }))}
    />
  </Section>
);

function PlanPage({ plan }: { plan: Plan }) {
  const { percent, features, steps } = plan;
  return (
    <section className="settings-page decisions-plan" aria-label={plan.title} tabIndex={0}>
      <h3>{plan.title}</h3>
      <p>
        {percent.total > 0
          ? `${share(percent.value)} ${t(percent.estimate ? "lite.head.estimate" : "lite.head.done")}`
          : t("lite.head.noSteps")}
      </p>
      {percent.total > 0 && (
        <ProgressBar label={t("lite.head.progress")} part={percent.value / 100} />
      )}
      {percent.was && <p>{fell(percent.was)}</p>}
      {features
        .toSorted((a, b) => a.order - b.order)
        .map((feature) => (
          <Steps
            key={feature.id}
            feature={feature}
            steps={steps
              .filter((step) => step.feature === feature.id)
              .sort((a, b) => a.order - b.order)}
          />
        ))}
    </section>
  );
}

function Plans({ plans }: { plans: readonly Plan[] }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const when = useWhen();
  const plan = plans.find(({ id }) => id === chosen) ?? plans[0]!;
  return (
    <div className="settings">
      <nav>
        <List label={t("decisions.plans")} className="settings-pages">
          {plans.map((one) => (
            <ListRow key={one.id} on={one === plan} onOpen={() => setChosen(one.id)}>
              <span className="decisions-plan-row">
                <span>{one.title}</span>
                <small>{[...endOf(one), when(one.updated)].join(", ")}</small>
              </span>
            </ListRow>
          ))}
        </List>
      </nav>
      <PlanPage key={plan.id} plan={plan} />
    </div>
  );
}

/** Over the workbench. While there are such plans it offers the command of the project's menu. */
export function DecisionsDialogs() {
  const project = useView((view) => view.project);
  const current = useData((data) => (project === null ? null : (data.plans[project] ?? null)));
  const { data } = useLoaded("plan.list", project === null ? null : { workspace: project }, {
    // Another plan took its place, or it was finished.
    changed: `${current?.id} ${current?.state}`,
  });
  const plans = earlierOf(data?.plans ?? [], current?.id ?? null);
  const hasPlans = plans.length > 0;
  const isOpen = usePro((pro) => pro.dialog?.kind === "plans");
  useCommand("plans", hasPlans ? { run: () => openDialog({ kind: "plans" }) } : null);
  return (
    <Dialog
      open={isOpen && hasPlans}
      onClose={closeDialog}
      title={t("decisions.plans")}
      icon="history"
      className="app-settings"
      start="[aria-current]"
    >
      <Plans plans={plans} />
    </Dialog>
  );
}
