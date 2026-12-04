import runtime from 'virtual:shifty-shaders-runtime'

/**
 * The script written to <project>/assets/shifty-shaders.js: Shifty's shader runtime with the
 * Shaders engine (MIT, github.com/shader-effects-inc/shaders) bundled in. See src/runtime/shaders.ts.
 */
export const SHADERS_JS = `/* Shifty shader fills: managed by Shifty (rewritten on update).
 * Rendering by Shaders (https://github.com/shader-effects-inc/shaders), MIT License,
 * Copyright (c) 2026 Shader Effects Inc. */
${runtime}`
