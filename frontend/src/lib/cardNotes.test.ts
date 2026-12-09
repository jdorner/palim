import { describe, expect, test } from "bun:test";
import { CARD_NOTES_MAX, type CardNote } from "$shared/present";
import { appendCardNote, withoutSentNotes } from "./cardNotes";

const n = (action: string, ref = "daily"): CardNote => ({ type: "workflow", ref, action });

describe("card notes", () => {
  test("append keeps the order and only the newest notes", () => {
    let pending: CardNote[] = [];
    for (let i = 0; i < CARD_NOTES_MAX + 3; i++) pending = appendCardNote(pending, n("run", `wf-${i}`));
    expect(pending).toHaveLength(CARD_NOTES_MAX);
    expect(pending[0]!.ref).toBe("wf-3");
    expect(pending.at(-1)!.ref).toBe(`wf-${CARD_NOTES_MAX + 2}`);
  });

  test("append drops a note with an invalid action name and extra fields", () => {
    expect(appendCardNote([], n("Run now"))).toEqual([]);
    const withExtra = { ...n("run"), value: "secret" } as CardNote;
    expect(appendCardNote([], withExtra)).toEqual([n("run")]);
  });

  test("removing sent notes keeps those recorded meanwhile", () => {
    const sent = [n("activate"), n("run")];
    const now = [n("activate"), n("run"), n("run")];
    expect(withoutSentNotes(now, sent)).toEqual([n("run")]);
  });

  test("removing sent notes tolerates notes already gone", () => {
    expect(withoutSentNotes([n("run")], [n("activate"), n("run")])).toEqual([]);
  });
});
