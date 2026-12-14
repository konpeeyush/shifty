/** The parts of Skia's PathKit (pathkit-wasm) Shifty uses, for booleans and outline stroke (#28). */
declare module 'pathkit-wasm/bin/pathkit.js' {
  export interface PkPath {
    copy(): PkPath
    op(other: PkPath, op: number): PkPath | null
    simplify(): PkPath | null
    stroke(opts: { width: number; join: number; cap: number; miter_limit?: number }): PkPath | null
    dash(on: number, off: number, phase: number): PkPath | null
    setFillType(t: number): void
    getFillTypeString(): string
    toCmds(): number[][]
    toSVGString(): string
    delete(): void
  }
  export interface PathKit {
    FromSVGString(d: string): PkPath | null
    PathOp: { DIFFERENCE: number; INTERSECT: number; UNION: number; XOR: number; REVERSE_DIFFERENCE: number }
    FillType: { WINDING: number; EVENODD: number }
    StrokeJoin: { MITER: number; ROUND: number; BEVEL: number }
    StrokeCap: { BUTT: number; ROUND: number; SQUARE: number }
  }
  const PathKitInit: (opts: { wasmBinary?: Uint8Array; locateFile?: (f: string) => string }) => Promise<PathKit>
  export default PathKitInit
}

/** PathKit's wasm as base64 (electron.vite.config.ts inlines it). */
declare module 'virtual:pathkit-wasm' {
  const base64: string
  export default base64
}
