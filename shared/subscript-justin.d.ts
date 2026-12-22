/**
 * Ambient type declaration for the `subscript/justin` subpath export.
 *
 * The `subscript` package ships types for its main entry (`subscript.d.ts`)
 * but not for the `/justin` preset subpath. This declares the default export
 * as a callable that compiles an expression string into an evaluator, matching
 * the runtime shape used in `templateEval.ts`, and `parse`, which the form
 * rules (`shared/forms/expression.ts`) use. It lives in `shared/` so the
 * frontend and portal builds see it too.
 */
declare module "subscript/justin" {
  /** A compiled expression evaluator: given a context object, returns a value. */
  export type Evaluator = (ctx?: Record<string, unknown>) => unknown;

  /**
   * Compile an expression string (justin preset: JSON + expressions +
   * templates + arrows) into an evaluator.
   *
   * @param source - The expression source
   * @returns A compiled evaluator function
   */
  const justin: (source: string) => Evaluator;

  /**
   * A syntax tree node: an identifier name, or an array of operator and
   * operands. A literal is an array whose operator is undefined.
   */
  export type AstNode = string | null | undefined | [operator: string | undefined, ...operands: unknown[]];

  /**
   * Parse an expression string into its syntax tree without evaluating it.
   *
   * @param source - The expression source
   * @returns The root node
   * @throws {SyntaxError} When the expression is malformed
   */
  export const parse: (source: string) => AstNode;

  export default justin;
}
