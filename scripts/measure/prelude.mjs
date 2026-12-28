// Import this first: it keeps the temporary folders inside the worktree and lets a caller name the
// host program through LEMON_TEST_HOST_BIN (tests/host.mjs reads LEMON_TEST_HOST when it loads).
import { useWorktreeTemp } from "./env.mjs";

useWorktreeTemp();
if (process.env.LEMON_TEST_HOST_BIN && !process.env.LEMON_TEST_HOST) {
  process.env.LEMON_TEST_HOST = process.env.LEMON_TEST_HOST_BIN;
}
