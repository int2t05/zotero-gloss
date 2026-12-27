import { fixtures } from "./prompt-fixtures.mjs";

try {
  const [command, id, ...extra] = process.argv.slice(2);
  if (command !== "get" || !id || extra.length) throw Error("用法：node scripts/prompt.mjs get ID");
  process.stdout.write((await fixtures()).taskPrompt(id));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
