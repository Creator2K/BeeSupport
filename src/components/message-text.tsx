/** Render message bodies as text, making only web URLs interactive. */
export function MessageText({ text }: { text: string }) {
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(/(?:https?:\/\/|\bwww\.)[^\s<>"'`，。！？；：、（）【】《》“”]+/gi)) {
    let label = match[0].replace(/[.,!?:;]+$/, "");
    if (label.endsWith(")")) {
      const extra = (label.match(/\)/g)?.length ?? 0) - (label.match(/\(/g)?.length ?? 0);
      if (extra > 0) label = label.replace(/\)+$/, (tail) => tail.slice(Math.min(tail.length, extra)));
    }
    let url: URL;
    try {
      url = new URL(/^www\./i.test(label) ? `https://${label}` : label);
    } catch {
      continue;
    }
    parts.push(text.slice(cursor, match.index));
    parts.push(
      <a key={match.index} href={url.href} target="_blank" rel="noopener noreferrer ugc"
        className="break-words underline underline-offset-2">
        {label}
      </a>,
    );
    cursor = match.index + label.length;
  }
  return <>{parts}{text.slice(cursor)}</>;
}
