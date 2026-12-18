// @abyss/cli library surface.
//
// The process entry is src/abyss.ts (a runnable module). It is intentionally NOT
// re-exported here: importing this package must not launch the CLI. Consumers
// that want the entry run the bin/dev script, which targets src/abyss.ts.
export { CLI_PACKAGE_NAME } from "#version";
