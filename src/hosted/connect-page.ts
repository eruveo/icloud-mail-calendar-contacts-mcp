/** The page somebody pastes an app-specific password on. No scripts, nothing from elsewhere. */
export type Problem = "shape" | "refused" | "unknown" | "wait" | "away";

const WORDS = {
  en: {
    title: "Connect iCloud",
    about: (app: string) =>
      `${app} only reads your calendars and never sees this password.`,
    make: (link: string) =>
      `Make one at ${link}, under App-Specific Passwords.`,
    email: "Apple Account email",
    password: "App-specific password",
    button: "Connect",
    sent: "iCloud is connected",
    back: "Back to the app",
    shape:
      "This isn’t an app-specific password. It looks like xxxx-xxxx-xxxx-xxxx.",
    refused: "Apple didn’t accept it. Check the email, or make a new app-specific password.",
    unknown: "This page ran out. Go back to the app and start again.",
    wait: "That was too many tries. Wait ten minutes.",
    away: "iCloud didn’t answer. Try again in a moment.",
  },
  cs: {
    title: "Připojit iCloud",
    about: (app: string) =>
      `${app} jen čte vaše kalendáře a tohle heslo nikdy neuvidí.`,
    make: (link: string) =>
      `Vytvoříte ho na ${link} v části Hesla pro konkrétní aplikace.`,
    email: "E-mail účtu Apple",
    password: "Heslo pro konkrétní aplikaci",
    button: "Připojit",
    sent: "iCloud je připojený",
    back: "Zpět do aplikace",
    shape:
      "Tohle není heslo pro konkrétní aplikaci. Vypadá jako xxxx-xxxx-xxxx-xxxx.",
    refused: "Apple ho nepřijal. Zkontrolujte e-mail, nebo si vytvořte nové heslo pro aplikaci.",
    unknown: "Tahle stránka vypršela. Vraťte se do aplikace a začněte znovu.",
    wait: "Příliš mnoho pokusů. Počkejte deset minut.",
    away: "iCloud neodpověděl. Zkuste to za chvíli znovu.",
  },
} as const;

const safe = (text: string) =>
  text.replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);

const shell = (lang: string, title: string, head: string, body: string) => `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">${head}
<style>
:root{color-scheme:light dark;--bg:light-dark(#f3f4f6,#111315);--card:light-dark(#fff,#1c1f22);--text:light-dark(#16181a,#f2f3f4);--soft:light-dark(#565b61,#a9aeb4);--line:light-dark(#8a9097,#6d747b);--bad:light-dark(#b3261e,#ff9d94)}
*{box-sizing:border-box}
body{margin:0;min-height:100svh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{width:100%;max-width:440px;background:var(--card);border-radius:32px;padding:24px}
h1{font-size:24px;line-height:1.25;margin:0 0 8px}p{margin:0 0 16px;color:var(--soft)}a{color:inherit}
label{display:block;font-weight:600;margin:0 0 16px}
input{display:block;width:100%;margin-top:6px;padding:12px 14px;font:inherit;font-weight:400;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px}
button,.go{display:block;width:100%;min-height:48px;padding:12px;font:inherit;font-weight:600;text-align:center;text-decoration:none;color:var(--card);background:var(--text);border:0;border-radius:8px;cursor:pointer}
:focus-visible{outline:2px solid var(--text);outline-offset:2px}
.bad{color:var(--bad)}.hint{font-size:14px;margin-top:-8px}
@media (max-width:520px){body{place-items:start stretch;background:var(--card)}main{padding:12px 4px}h1{font-size:28px}input{border-radius:14px;min-height:52px}button,.go{border-radius:26px;min-height:52px}}
@supports (corner-shape:squircle){main,input,button,.go{corner-shape:squircle}}
</style></head><body><main>${body}</main></body></html>`;

export function page(ask: {
  returnTo: string;
  state: string;
  challenge: string;
  lang: "cs" | "en";
  app: string;
  email?: string;
  problem?: Problem;
}): string {
  const w = WORDS[ask.lang];
  const app = safe(ask.app);
  const kept = { return_to: ask.returnTo, state: ask.state, challenge: ask.challenge, lang: ask.lang };
  const link = `<a href="https://account.apple.com" target="_blank" rel="noreferrer noopener">account.apple.com</a>`;
  return shell(
    ask.lang,
    w.title,
    "",
    `<h1>${w.title}</h1><p>${w.about(app)}</p>
<form method="post" action="/connect">
${Object.entries(kept)
  .map(([name, value]) => `<input type="hidden" name="${name}" value="${safe(value)}">`)
  .join("")}
${ask.problem ? `<p class="bad" role="alert">${w[ask.problem]}</p>` : ""}
<label>${w.email}<input name="email" type="email" required autocomplete="username" value="${safe(ask.email ?? "")}"></label>
<label>${w.password}<input name="password" type="password" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="xxxx-xxxx-xxxx-xxxx"></label>
<p class="hint">${w.make(link)}</p>
<button>${w.button}</button></form>`,
  );
}

/**
 * Back to the app by a page, not by a redirect: browsers hold a form's redirects to the same rule
 * as the form itself, and this one may only be sent here.
 */
export function sentPage(lang: "cs" | "en", back: string): string {
  const w = WORDS[lang];
  return shell(
    lang,
    w.sent,
    `<meta http-equiv="refresh" content="0;url=${safe(back)}">`,
    `<h1>${w.sent}</h1><a class="go" href="${safe(back)}">${w.back}</a>`,
  );
}
