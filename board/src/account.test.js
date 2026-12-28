import assert from "node:assert/strict";
import test from "node:test";
import { SUPABASE, accountsOn, mergeLists } from "./account.config.js";

test("only a publishable key can ever be published", () => {
  accountsOn(SUPABASE); // what is in the file now
  const url = "https://abcd1234.supabase.co";
  assert.equal(accountsOn({ url: "", key: "" }), false);
  assert.equal(accountsOn({ url, key: "sb_publishable_a-B_1" }), true);
  for (const key of ["sb_secret_abc", "eyJhbGciOiJIUzI1NiJ9.e30.x", "", "sb_publishable_x sb_secret_y"]) assert.throws(() => accountsOn({ url, key }));
  for (const bad of ["http://abcd.supabase.co", "https://abcd.supabase.co.evil.example", ""]) assert.throws(() => accountsOn({ url: bad, key: "sb_publishable_a" }));
});

test("changes made on two devices both survive", () => {
  assert.deepEqual(mergeLists(["AAPL", "MU"], ["AAPL", "NKE"], ["AAPL", "MU", "INFY"]), ["AAPL", "INFY", "NKE"], "MU removed here, NKE added here, INFY added there");
  assert.deepEqual(mergeLists([], ["NKE"], ["AAPL"]), ["AAPL", "NKE"], "first sign-in keeps what was already followed");
  assert.deepEqual(mergeLists(["AAPL"], ["AAPL"], []), [], "cleared on the other device");
});
