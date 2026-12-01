/**
 * Keeps the process alive until a promise settles. A command that opens the library itself (ADR-069) waits for the
 * start-up scan, and the scanner waits for files still being written on a timer that does not hold the event loop
 * (a server must be able to stop while it waits). Without a server, nothing else holds the loop either: a command
 * run within two seconds of a file landing in the library would end right there — no output, exit code 0, nothing
 * done. So a command holds the loop itself until it has answered.
 */
export async function holdOpen<T>(p: Promise<T>): Promise<T> {
  const t = setInterval(() => {}, 0x7fffffff)
  try { return await p } finally { clearInterval(t) }
}
