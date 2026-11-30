/**
 * Quoting for a command line a remote POSIX shell will parse (`asm sync`,
 * #919). `ssh host CMD` hands CMD to the remote login shell as one string, so
 * every word asm puts in it goes through {@link shellQuote}: the one place a
 * skill name, path, ref or temp dir becomes shell text.
 */

/**
 * Characters refused in a remote word: C0 controls (newline, CR, NUL, ESC,
 * …) and DEL. Inside single quotes sh, bash, zsh and fish keep them literal,
 * but csh/tcsh end a command at a newline even there, and NUL cannot reach
 * the remote at all, so a word holding one is refused, not quoted.
 */
// eslint-disable-next-line no-control-regex
const UNQUOTABLE = /[\x00-\x1f\x7f]/;

/** Thrown for a word {@link shellQuote} will not put on a remote command line. */
export class UnsafeShellWordError extends Error {}

/**
 * `word` as one single-quoted shell word: `'` becomes `'\''`, everything
 * else is literal, so `$(…)`, backticks, `;`, `|`, globs, spaces and a
 * leading `-` reach the remote program unchanged and run nothing. Throws
 * {@link UnsafeShellWordError} for a word with a control character.
 */
export function shellQuote(word: string): string {
  if (UNQUOTABLE.test(word)) {
    throw new UnsafeShellWordError(
      `refusing to send a value with control characters to the remote shell: ${JSON.stringify(word)}`,
    );
  }
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** `words` as one remote command line, each word through {@link shellQuote}. */
export function shellCommand(words: readonly string[]): string {
  if (words.length === 0) {
    throw new Error("shellCommand requires at least one word");
  }
  return words.map(shellQuote).join(" ");
}
