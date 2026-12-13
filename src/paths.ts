// Folder paths from the shell, shown in titles and the sidebar. They come in
// two shapes: "/Users/name/x" (macOS, Linux, WSL, remote hosts) and
// "C:\Users\name\x" (Windows, RKTTY-10).

/** The path from an OSC 7 "file://host/path" (percent-escapes decoded). A
 * Windows path arrives as "file://host/C:/Users/x" and comes back as "C:\Users\x". */
export function parseOsc7(data: string): string {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data);
  if (!m) return "";
  let path: string;
  try {
    path = decodeURIComponent(m[1]);
  } catch {
    path = m[1]; // a raw path with a stray %
  }
  // "/C:/Users/x", or "/C:\Users\x" from cmd.exe's prompt.
  if (/^\/[A-Za-z]:([\\/]|$)/.test(path)) {
    path = path.slice(1).replace(/\//g, "\\");
    if (path.length === 2) path += "\\";
  }
  return path;
}

/** /Users/name/x or C:\Users\name\x as ~/x or ~\x, for display. */
export function tildify(path: string): string {
  return path.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~").replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/i, "~");
}

/** The last part of a path ("vormux"); the root itself ("/", "C:\") for a root. */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (/^[A-Za-z]:[\\/]?$/.test(path)) return path.slice(0, 2) + "\\";
  return parts.length ? parts[parts.length - 1] : "/";
}

/** A local workspace's name: "Home" in the home folder, else the folder's name. */
export function workspaceName(path: string): string {
  return tildify(path) === "~" ? "Home" : folderName(path);
}
