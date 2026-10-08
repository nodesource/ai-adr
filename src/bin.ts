import { main } from "./cli.ts";

// A reader that stops early (`adrctl list | head -1`) closes the pipe. Exit quietly with the
// command's own status, as command-line tools do, instead of crashing with a stack trace.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code !== "EPIPE") throw err;
    process.exit();
  });
}

process.exitCode = main(process.argv.slice(2));
