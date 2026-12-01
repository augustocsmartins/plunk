import {describe, expect, it} from "vitest";

import {mergeManagedPages, publishableManagedPages} from "../MetaManagedPageList.js";

describe("Meta managed page list", () => {
  it("returns every listed page, including pages without a token", () => {
    expect(mergeManagedPages([{id: "page_1", name: "No Access"}, {id: "page_2", access_token: "token"}]))
      .toEqual([{id: "page_2", access_token: "token"}, {id: "page_1", name: "No Access"}]);
  });

  it("keeps the first token-bearing occurrence of each page", () => {
    expect(mergeManagedPages([{id: "a"}, {id: "b", access_token: "direct"}, {id: "a", access_token: "portfolio"}, {id: "b", access_token: "other"}]))
      .toEqual([{id: "b", access_token: "direct"}, {id: "a", access_token: "portfolio"}]);
  });

  it("only offers pages carrying a nonempty token for publishing", () => {
    expect(publishableManagedPages([{id: "a"}, {id: "b", access_token: "token"}, {id: "c", access_token: ""}]))
      .toEqual([{id: "b", access_token: "token"}]);
  });
});
