/** Roster import tooling — operator CLIs and tests only. Deliberately not re-exported from the
 * package root: the web app never imports or runs roster writes. */
export * from "./types";
export * from "./canonical";
export * from "./validate-manifest";
export * from "./allocate-numbers";
export * from "./legacy";
export * from "./lock";
export * from "./snapshot";
export * from "./verify";
export * from "./target";
export * from "./publication";
export * from "./plan";
export * from "./apply";
export * from "./jersey-update";
export * from "./private-metadata";
export * from "./recovery";
export * from "./adopt";
export * from "./file-boundary";
export * from "./report";
export { ROSTER_2026_27_DRAFT_V1 } from "./manifests/2026-27-draft-v1";
export { ROSTER_2026_27_DRAFT_V2 } from "./manifests/2026-27-draft-v2";
