/**
 * Gives the last answer again while nothing in it is another. Events come many a second, and what
 * reads such an answer is drawn again only when it says something else.
 */
export function kept<A extends readonly unknown[], R>(of: (...args: A) => R): (...args: A) => R {
  let last: { args: A; text: string; answer: R } | null = null;
  return (...args) => {
    if (last !== null && args.every((arg, i) => arg === last!.args[i])) return last.answer;
    const answer = of(...args);
    const text = JSON.stringify(answer);
    last = text === last?.text ? { ...last, args } : { args, text, answer };
    return last.answer;
  };
}
