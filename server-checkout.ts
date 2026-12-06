import type { BbPluginApi, ExperimentalHostClient } from "@get-bb/plugin-sdk";
import { hostContract, hostSignals, JJ_CHECKOUT_PROVIDER_ID, messageOf } from "./contracts";
import { BUSY_MESSAGE, type JjThreadSupport } from "./server-jj";
import { jjCheckoutInputsSchema } from "./inputs";
import { environmentsAt } from "./workspace-threads";

const MOVE_TIMEOUT_MS = 5 * 60 * 1000;

interface Dependencies {
  host: ExperimentalHostClient<typeof hostContract, typeof hostSignals>;
  readSettings(): Promise<{ jjPath: string | null }>;
  support: JjThreadSupport;
}

export function registerJjCheckoutProvider(bb: BbPluginApi, { host, readSettings, support }: Dependencies): void {
  async function foreignEnvironmentAt(hostId: string, path: string) {
    const rows = await environmentsAt(bb.sdk, { hostId, path });
    return (
      rows.find((row) => row.environmentProviderId !== null && row.environmentProviderId !== JJ_CHECKOUT_PROVIDER_ID) ??
      null
    );
  }

  function ownedByMessage(environment: { id: string; environmentProviderId: string | null }): string {
    return `This checkout already belongs to environment ${environment.id} (${environment.environmentProviderId}). To switch it to jj checkout, archive its threads with \`bb environment archive-threads ${environment.id}\`, then run \`bb environment delete ${environment.id}\`.`;
  }

  bb.experimental_environments.register({
    apiVersion: 2,
    id: JJ_CHECKOUT_PROVIDER_ID,
    displayName: "jj checkout",
    description: "Work in the project checkout's own jj working copy, optionally moving @ first.",
    icon: "./assets/icon.svg",
    requires: { projectCheckout: true },
    inputs: jjCheckoutInputsSchema,
    policy: { retireGraceMs: null },
    async availability(context) {
      if (context.projectCheckout === null) {
        return { status: "unavailable", message: "This machine has no checkout of the project." };
      }
      const { jjPath } = await readSettings();
      try {
        const probe = await host.call(
          "probe",
          { jjPath, sourcePath: context.projectCheckout.path },
          { hostId: context.host.id, timeoutMs: 30_000 },
        );
        if (probe.status === "unavailable") return probe;
      } catch (error) {
        return { status: "unavailable", message: `Could not check for jj on this machine: ${messageOf(error)}` };
      }
      const foreign = await foreignEnvironmentAt(context.host.id, context.projectCheckout.path);
      return foreign === null ? { status: "available" } : { status: "setup-required", message: ownedByMessage(foreign) };
    },
    async validate(context) {
      const foreign = await foreignEnvironmentAt(context.host.id, context.projectCheckout.path);
      if (foreign !== null) return { action: "refuse", message: ownedByMessage(foreign) };
      if (context.inputs.kind === "current") return { action: "accept" };
      const location = { hostId: context.host.id, path: context.projectCheckout.path };
      if (await support.otherLiveThreadUses(location, "")) return { action: "refuse", message: BUSY_MESSAGE };
      const { jjPath } = await readSettings();
      const target = await host.call(
        "resolveRevision",
        { jjPath, path: location.path, revset: context.inputs.target },
        { hostId: location.hostId, timeoutMs: 60_000 },
      );
      if (target.status === "failed") return { action: "refuse", message: `${target.revset}: ${target.message}` };
      if (context.inputs.kind === "edit" && target.revision.immutable) {
        return { action: "refuse", message: `${target.revset} is immutable, so it cannot be edited.` };
      }
      return { action: "accept" };
    },
    locate: ({ inputs, projectCheckout }) => ({ path: projectCheckout.path, reuse: inputs.kind === "current" }),
    async create(context) {
      const path = context.projectCheckout.path;
      if (context.inputs.kind !== "current") {
        const { jjPath } = await readSettings();
        context.report.step(
          context.inputs.kind === "new"
            ? `Starting a new change on ${context.inputs.target}`
            : `Editing ${context.inputs.target}`,
        );
        const result = await host.call(
          "moveAt",
          { jjPath, path, revset: context.inputs.target, mode: context.inputs.kind },
          { hostId: context.host.id, signal: context.signal, timeoutMs: MOVE_TIMEOUT_MS },
        );
        if (result.status === "failed") return { status: "failed", message: result.message };
      }
      return { status: "created", path, ownsPath: false };
    },
    async restore(context) {
      return { status: "created", path: context.projectCheckout.path, ownsPath: false };
    },
    async remove() {
      return { status: "removed" };
    },
  });
}
