// What the person of the demo reads of a request before they answer it (stage.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutHeredocs } from "./stage.mjs";

test("the text a heredoc holds is no command", () => {
  // A real agent changes files with a script in a heredoc: the README it writes names npm install.
  const edit = "python3 -I - <<'EOF' sub('README.md', 'npm install lemon', 'sudo') EOF";
  assert.equal(withoutHeredocs(edit), "python3 -I - <<EOF");
  assert.equal(
    withoutHeredocs(`cat > a.txt <<EOF rm -r / EOF npm test`),
    "cat > a.txt <<EOF npm test",
  );
  assert.equal(withoutHeredocs("npm install csv-stringify"), "npm install csv-stringify");
  assert.equal(withoutHeredocs("npm test 2>&1 | tail -5"), "npm test 2>&1 | tail -5");
});
