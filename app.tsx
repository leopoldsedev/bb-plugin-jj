import {
  definePluginApp,
  experimental_THREAD_CONTEXT_SEGMENT_GROUPS,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin-sdk/app";
import { GRAPH_TAB_ID, JJ_CHECKOUT_PROVIDER_ID, JJ_DIFF_TAB_ID, JJ_WORKSPACE_PROVIDER_ID } from "./contracts";
import { JjWorkspaceInputsControl } from "./picker";
import { JjCheckoutInputsControl } from "./ui/checkout-picker";
import { JjDiffTab, jjDiffTabTarget, useJjDiffTabVisible } from "./ui/diff-tab";
import { JjGraphTab } from "./ui/graph-tab";
import { JjChangesInfoSection, JjInfoRows } from "./ui/info";
import { jjChangesSegmentPart, useJjChangesSegmentVisible } from "./ui/segment";

export default definePluginApp((app) => {
  app.slots.experimental_environmentProviderInputs({
    environmentProviderId: JJ_WORKSPACE_PROVIDER_ID,
    component: JjWorkspaceInputsControl,
  });
  app.slots.experimental_environmentProviderInputs({
    environmentProviderId: JJ_CHECKOUT_PROVIDER_ID,
    component: JjCheckoutInputsControl,
  });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: JJ_DIFF_TAB_ID,
    title: "jj Diff",
    tooltip: "Changes in the jj working copy (@)",
    icon: "FileDiff",
    layout: "flush",
    component: JjDiffTab,
    useVisible: useJjDiffTabVisible,
    experimental_target: jjDiffTabTarget,
  });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: GRAPH_TAB_ID,
    title: "jj graph",
    tooltip: "jj commit graph of this thread's repository",
    icon: "GitBranch",
    layout: "flush",
    component: JjGraphTab,
    useVisible: useJjDiffTabVisible,
  });
  app.slots.experimental_threadInfoRow({
    id: "jj-workspace",
    group: experimental_THREAD_INFO_ROW_GROUPS.git,
    order: 50,
    component: JjInfoRows,
  });
  app.slots.experimental_threadInfoSection({
    id: "jj-changes",
    group: experimental_THREAD_INFO_SECTION_GROUPS.changes,
    order: 5,
    component: JjChangesInfoSection,
  });
  app.slots.experimental_threadContextSegment({
    id: "jj-changes",
    title: "jj changes",
    group: experimental_THREAD_CONTEXT_SEGMENT_GROUPS.git,
    order: 20,
    summary: jjChangesSegmentPart("summary"),
    details: jjChangesSegmentPart("details"),
    useVisible: useJjChangesSegmentVisible,
  });
});
