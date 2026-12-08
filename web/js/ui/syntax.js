// A tiny Python highlighter for the lines RunForge writes (see "Code lines" in
// DESIGN.md): names, .method calls, whole numbers, keyword arguments, True / False,
// brackets and # comments. Anything else is plain text, so a half-typed line still shows.
// Blues and whites only: the colors are in faceplate.css (.tok-*).

const KEYWORDS = new Set(["True", "False", "None", "and", "or", "not", "if", "else", "for", "in", "def", "return", "import", "from", "while", "pass"]);

// [[kind, text], ...] for one line. kind: comment, kw, num, call, method, kwarg, name,
// punct, str, space, text.
export function tokenize(line) {
  const out = [];
  const re = /(#.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|(\s+)|([()[\]{},.=+\-*/:<>])|(.)/gy;
  let m;
  let prev = ""; // the last token that wasn't a space
  while ((m = re.exec(line)) !== null && m[0] !== "") {
    const [text, comment, str, num, word, space, punct] = m;
    let kind = "text";
    if (comment) kind = "comment";
    else if (str) kind = "str";
    else if (num) kind = "num";
    else if (word) {
      const rest = line.slice(re.lastIndex);
      if (KEYWORDS.has(word)) kind = "kw";
      else if (/^\s*=(?!=)/.test(rest)) kind = "kwarg";
      else if (prev === ".") kind = "method";
      else if (/^\s*\(/.test(rest)) kind = "call";
      else kind = "name";
    } else if (space) kind = "space";
    else if (punct) kind = "punct";
    out.push([kind, text]);
    if (!space) prev = text;
  }
  // a minus sign right before a number belongs to it
  for (let i = 0; i < out.length - 1; i++) {
    if (out[i][1] === "-" && out[i + 1][0] === "num" && (i === 0 || ["punct", "space"].includes(out[i - 1][0]))) {
      out.splice(i, 2, ["num", "-" + out[i + 1][1]]);
    }
  }
  return out;
}

// The line as DOM nodes: <span class="tok-…"> per token, plain text for spaces.
export function highlight(line) {
  return tokenize(line).map(([kind, text]) => {
    if (kind === "space" || kind === "text") return document.createTextNode(text);
    const span = document.createElement("span");
    span.className = `tok-${kind}`;
    span.textContent = text;
    return span;
  });
}
