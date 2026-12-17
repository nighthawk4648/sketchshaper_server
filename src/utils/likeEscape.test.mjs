import test from "node:test";
import assert from "node:assert/strict";
import { escapeLike } from "./likeEscape.mjs";

test("escapeLike puts a backslash before %, _ and \\ and leaves other text alone", () => {
  assert.equal(escapeLike("50%_off\\"), "50\\%\\_off\\\\");
  assert.equal(escapeLike("chair"), "chair");
});
