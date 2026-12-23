/**
 * The rules a Windows contrast theme adds to an element. jsdom applies no
 * media query, so this reads what Griffel wrote for that one: a style element
 * of its own, with every rule in an `@media` block.
 */
export function contrastStyle(element: Element): string {
  return [...document.querySelectorAll<HTMLStyleElement>("style[media*='forced-colors']")]
    .flatMap((style) => [...(style.sheet?.cssRules ?? [])] as CSSMediaRule[])
    .flatMap((block) => [...block.cssRules] as CSSStyleRule[])
    .filter((rule) => element.matches(rule.selectorText))
    .map((rule) => rule.cssText)
    .join("\n");
}
