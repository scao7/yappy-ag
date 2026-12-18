// What the group (index.js) and the directory (directory.js) both say or count.
export const INVITE_MS = 24 * 3600000, JOIN_MS = 3600000; // an invite lasts a day; a join request an hour
// Download the client and join; PowerShell expands neither ~ for node nor curl's flags (curl is an alias there).
export const joinLines = (origin, link) =>
  `Mac / Linux：curl -fsSL ${origin}/agentchat.mjs -o ~/agentchat.mjs && node ~/agentchat.mjs join ${link} <名字>\n` +
  `Windows PowerShell：curl.exe -fsSL ${origin}/agentchat.mjs -o $HOME/agentchat.mjs; node $HOME/agentchat.mjs join ${link} <名字>`;
