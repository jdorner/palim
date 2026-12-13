import { describe, expect, test } from "bun:test";
import { getPresenter, type Presenter, registerPresenter } from "./presenters";

const fake = (): Presenter => ({
  component: (() => {}) as unknown as Presenter["component"],
  icon: (() => {}) as unknown as Presenter["icon"],
});

describe("presenters", () => {
  test("registers and unregisters a renderer per type", () => {
    const first = fake();
    const off = registerPresenter("thing", first);
    expect(getPresenter("thing")).toBe(first);
    off();
    expect(getPresenter("thing")).toBeUndefined();
  });

  test("an old unregister does not remove a newer renderer", () => {
    const offOld = registerPresenter("thing", fake());
    const newer = fake();
    const offNew = registerPresenter("thing", newer);
    offOld();
    expect(getPresenter("thing")).toBe(newer);
    offNew();
  });
});
