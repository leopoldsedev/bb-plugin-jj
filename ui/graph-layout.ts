import type { GraphCommit } from "../contracts";

export interface LaneSegment {
  fromLane: number;
  toLane: number;
  dashed: boolean;
  colorLane: number;
}

export interface GraphRow {
  lane: number;
  width: number;
  top: LaneSegment[];
  bottom: LaneSegment[];
  missingStub: boolean;
}

interface LaneState {
  target: string;
  dashed: boolean;
  color: number;
}

function openLane(lanes: Array<LaneState | null>): number {
  const index = lanes.indexOf(null);
  if (index >= 0) return index;
  lanes.push(null);
  return lanes.length - 1;
}

export function layoutGraph(commits: readonly GraphCommit[]): GraphRow[] {
  const lanes: Array<LaneState | null> = [];
  const rows: GraphRow[] = [];
  let nextColor = 0;

  for (const commit of commits) {
    const incoming: number[] = [];
    lanes.forEach((state, index) => {
      if (state?.target === commit.commitId) incoming.push(index);
    });

    let lane: number;
    let color: number;
    if (incoming.length > 0) {
      lane = incoming[0]!;
      color = lanes[lane]!.color;
    } else {
      lane = openLane(lanes);
      color = nextColor;
      nextColor += 1;
    }

    const top: LaneSegment[] = [];
    lanes.forEach((state, index) => {
      if (!state) return;
      top.push({
        fromLane: index,
        toLane: state.target === commit.commitId ? lane : index,
        dashed: state.dashed,
        colorLane: state.color,
      });
    });

    const next = lanes.map((state) => (state?.target === commit.commitId ? null : state));
    const bottom: LaneSegment[] = [];
    const created = new Set<number>();
    while (next.length <= lane) next.push(null);

    commit.parents.forEach((parent, index) => {
      let target = next.findIndex((state) => state?.target === parent.commitId);
      if (target >= 0) {
        const existing = next[target]!;
        if (existing.dashed && !parent.elided) existing.dashed = false;
      } else {
        target = index === 0 && next[lane] === null ? lane : openLane(next);
        const parentColor = index === 0 ? color : nextColor++;
        next[target] = { target: parent.commitId, dashed: parent.elided, color: parentColor };
        created.add(target);
      }
      bottom.push({ fromLane: lane, toLane: target, dashed: parent.elided, colorLane: next[target]!.color });
    });

    next.forEach((state, index) => {
      if (!state || created.has(index)) return;
      bottom.push({ fromLane: index, toLane: index, dashed: state.dashed, colorLane: state.color });
    });

    while (next.length > 0 && next[next.length - 1] === null) next.pop();

    const width = Math.max(lanes.length, next.length, lane + 1);
    rows.push({ lane, width, top, bottom, missingStub: commit.missingParents });
    lanes.splice(0, lanes.length, ...next);
  }

  return rows;
}
