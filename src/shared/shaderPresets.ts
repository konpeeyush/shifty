/**
 * Shader fill presets, drawn by the Shaders engine (github.com/shader-effects-inc/shaders, MIT)
 * in assets/shifty-shaders.js. Adapted from Shaders preset compositions with Shifty's own names,
 * palettes and settings. Colors are palette slots: "$c0" (or "$c0/80" with alpha) is replaced
 * by the layer's data-colors at runtime; every "speed" prop is scaled by data-speed.
 */

export interface ShaderComponent {
  type: string
  id?: string
  props: Record<string, unknown>
  children?: ShaderComponent[]
}

export interface ShaderPresetDef {
  id: string
  name: string
  /** Default palette (one entry per editable color) */
  colors: string[]
  components: ShaderComponent[]
}

export const SHADER_PRESET_DEFS: ShaderPresetDef[] = [
  {
    "id": "aurora",
    "name": "Aurora",
    "colors": [
      "#7c3aed",
      "#22d3a6",
      "#38bdf8",
      "#0b1026"
    ],
    "components": [
      {
        "type": "Swirl",
        "props": {
          "colorA": "$c0",
          "colorB": "$c1",
          "detail": 1.6
        }
      },
      {
        "type": "Aurora",
        "props": {
          "balance": 73,
          "blendMode": "linearDodge",
          "center": {
            "x": 0.33,
            "y": 0.36
          },
          "colorA": "$c2",
          "colorB": "$c3",
          "colorC": "$c2",
          "colorSpace": "oklab",
          "height": 84,
          "intensity": 75,
          "rayDensity": 24,
          "seed": 25,
          "speed": 5.04,
          "waviness": 78
        }
      },
      {
        "type": "FilmGrain",
        "props": {
          "strength": 0.1
        }
      }
    ]
  },
  {
    "id": "lava",
    "name": "Lava",
    "colors": [
      "#ff6b3d",
      "#ffb347",
      "#2a0f3d"
    ],
    "components": [
      {
        "type": "SolidColor",
        "props": {
          "color": "$c0"
        }
      },
      {
        "type": "Blob",
        "props": {
          "center": {
            "x": 0.08,
            "y": 0.23
          },
          "colorA": "$c1",
          "colorB": "$c2",
          "colorSpace": "oklab",
          "deformation": 5,
          "seed": 44,
          "size": 1.35,
          "softness": 2
        }
      },
      {
        "type": "FilmGrain",
        "props": {
          "strength": 0.1
        }
      }
    ]
  },
  {
    "id": "clouds",
    "name": "Clouds",
    "colors": [
      "#dbeafe",
      "#93c5fd",
      "#fef3c7",
      "#1e3a8a"
    ],
    "components": [
      {
        "type": "SolidColor",
        "props": {
          "color": "$c0"
        }
      },
      {
        "type": "Fog",
        "id": "idmo78g2qa8dpr72ig3",
        "props": {
          "blending": 0.9,
          "colorB": "$c1",
          "detail": 3,
          "mouseInfluence": 0.4,
          "seed": 392,
          "visible": false
        }
      },
      {
        "type": "FlowingGradient",
        "props": {
          "colorA": "$c1",
          "colorB": "$c2",
          "colorC": "$c3",
          "colorD": "$c3",
          "colorSpace": "oklab",
          "distortion": 0,
          "maskSource": "idmo78g2qa8dpr72ig3",
          "maskType": "luminance",
          "seed": 24,
          "speed": 3.2
        }
      },
      {
        "type": "FilmGrain",
        "props": {
          "strength": 0.075
        }
      }
    ]
  },
  {
    "id": "dither-wave",
    "name": "Dither wave",
    "colors": [
      "#0f172a",
      "#f97316",
      "#fde68a",
      "#e2e8f0"
    ],
    "components": [
      {
        "type": "LinearGradient",
        "props": {
          "angle": 180,
          "center": {
            "x": 0.5,
            "y": 0.5
          },
          "colorA": "$c0",
          "colorB": "$c1",
          "colorSpace": "oklab",
          "edges": "mirror",
          "end": {
            "x": 0.9,
            "y": 0.82
          },
          "endColor": "$c2",
          "start": {
            "x": 0.24,
            "y": 0.03
          },
          "startColor": "$c3"
        }
      },
      {
        "type": "Dither",
        "id": "idmgijmh7s6y9u9f0ao",
        "props": {
          "opacity": 0,
          "pixelSize": 5,
          "threshold": 0.24,
          "visible": false
        },
        "children": [
          {
            "type": "SineWave",
            "props": {
              "amplitude": 0.21,
              "angle": 95,
              "frequency": 0.6,
              "softness": 1,
              "thickness": 0.81
            }
          }
        ]
      },
      {
        "type": "LinearGradient",
        "props": {
          "center": {
            "x": 0.5,
            "y": 0.5
          },
          "colorA": "$c0",
          "colorB": "$c0",
          "colorSpace": "oklch",
          "endColor": "$c2",
          "maskSource": "idmgijmh7s6y9u9f0ao",
          "startColor": "$c3"
        }
      }
    ]
  },
  {
    "id": "dot-gradient",
    "name": "Dot gradient",
    "colors": [
      "#6366f1",
      "#ec4899",
      "#f8fafc"
    ],
    "components": [
      {
        "type": "LinearGradient",
        "props": {
          "colorA": "$c0",
          "colorB": "$c1",
          "colorSpace": "oklch",
          "edges": "mirror",
          "end": {
            "x": 0.2,
            "y": 0.9
          },
          "start": {
            "x": 0,
            "y": 0.3
          }
        }
      },
      {
        "type": "WaveDistortion",
        "props": {
          "angle": 119,
          "frequency": 0.6,
          "strength": 0.33
        }
      },
      {
        "type": "DotGrid",
        "props": {
          "blendMode": "linearDodge",
          "color": "$c2",
          "dotSize": 0.04,
          "twinkle": 1
        }
      }
    ]
  },
  {
    "id": "swirl",
    "name": "Swirl",
    "colors": [
      "#f472b6",
      "#a78bfa"
    ],
    "components": [
      {
        "type": "Swirl",
        "props": {
          "blend": 50,
          "colorA": "$c0",
          "colorB": "$c1",
          "colorSpace": "oklab",
          "detail": 1.2
        }
      },
      {
        "type": "ConcentricSpin",
        "props": {
          "center": {
            "x": 0,
            "y": 0
          },
          "rings": 9,
          "smoothness": 0.76,
          "speed": -1.08,
          "speedRandomness": 0.14
        }
      },
      {
        "type": "Paper",
        "props": {
          "roughness": 0.2
        }
      }
    ]
  },
  {
    "id": "neon-flow",
    "name": "Neon flow",
    "colors": [
      "#00e5ff",
      "#ff2bd6",
      "#120024",
      "#7cff6b"
    ],
    "components": [
      {
        "type": "Swirl",
        "props": {
          "blend": 45,
          "colorA": "$c0",
          "colorB": "$c1",
          "colorSpace": "oklch",
          "detail": 1.8,
          "speed": 0.8
        }
      },
      {
        "type": "Blob",
        "props": {
          "center": {
            "x": 0.72,
            "y": 0.35
          },
          "colorB": "$c2",
          "colorSpace": "oklch",
          "deformation": 0.8,
          "highlightColor": "$c3",
          "highlightIntensity": 0.3,
          "highlightX": 0.4,
          "highlightY": -0.4,
          "highlightZ": 0.6,
          "seed": 40,
          "size": 0.65,
          "softness": 0.85,
          "speed": 0.9
        }
      },
      {
        "type": "WaveDistortion",
        "props": {
          "angle": 135,
          "edges": "mirror",
          "frequency": 3.5,
          "speed": 1.8,
          "strength": 0.08
        }
      },
      {
        "type": "ChromaticAberration",
        "props": {
          "angle": 45,
          "blueOffset": 1.2,
          "redOffset": -1.2,
          "strength": 0.015
        }
      },
      {
        "type": "FilmGrain",
        "props": {
          "strength": 0.12
        }
      }
    ]
  },
  {
    "id": "watercolor",
    "name": "Watercolor",
    "colors": [
      "#f4a6a6",
      "#9ad1d4",
      "#f6e7c1"
    ],
    "components": [
      {
        "type": "MultiPointGradient",
        "props": {
          "colorA": "$c0",
          "colorB": "$c0",
          "colorC": "$c1",
          "colorD": "$c0",
          "colorE": "$c2",
          "positionA": {
            "x": 0.24,
            "y": 0.08
          },
          "positionB": {
            "x": 0.81,
            "y": 0.19
          },
          "positionC": {
            "x": 0.68,
            "y": 0.64
          },
          "positionD": {
            "x": 0.35,
            "y": 1
          },
          "positionE": {
            "x": 0.23,
            "y": 0.48
          },
          "smoothness": 2.1
        }
      },
      {
        "type": "WaveDistortion",
        "props": {
          "angle": 196,
          "frequency": 0.8,
          "strength": 0.45
        }
      },
      {
        "type": "Liquify",
        "props": {
          "damping": 0.7,
          "radius": 1.5,
          "stiffness": 15
        }
      },
      {
        "type": "Paper",
        "props": {
          "displacement": 1,
          "grainScale": 0.1,
          "roughness": 0.1,
          "seed": 26
        }
      },
      {
        "type": "FilmGrain",
        "props": {
          "strength": 0.4
        }
      }
    ]
  },
  {
    "id": "grid-glow",
    "name": "Grid glow",
    "colors": [
      "#0b0f1a",
      "#3b82f6",
      "#a855f7"
    ],
    "components": [
      {
        "type": "FlowingGradient",
        "props": {
          "colorB": "$c0/ff",
          "colorC": "$c1",
          "colorD": "$c2",
          "colorSpace": "oklab",
          "distortion": 0.2,
          "seed": 30,
          "visible": true
        }
      },
      {
        "type": "Grid",
        "props": {
          "blendMode": "linearDodge",
          "cells": 30,
          "opacity": 0.01,
          "thickness": 0.4
        }
      },
      {
        "type": "FilmGrain",
        "props": {
          "strength": 0.1
        }
      }
    ]
  },
  {
    "id": "oil-slick",
    "name": "Oil slick",
    "colors": [
      "#1e1b4b",
      "#22d3ee",
      "#f472b6",
      "#facc15"
    ],
    "components": [
      {
        "type": "FilmGrain",
        "props": {
          "animated": 0,
          "strength": 0.75
        },
        "children": [
          {
            "type": "ProgressiveBlur",
            "props": {
              "angle": 135,
              "center": {
                "x": 0.75,
                "y": 0.25
              },
              "falloff": 0.45,
              "intensity": 2250
            },
            "children": [
              {
                "type": "Swirl",
                "props": {
                  "blend": 65,
                  "coarseX": 50,
                  "coarseY": 50,
                  "colorA": "$c0",
                  "colorB": "$c1",
                  "colorC": "$c2",
                  "colorSpace": "oklch",
                  "complexity": 5.5,
                  "detail": 1.2,
                  "fineX": 50,
                  "fineY": 50,
                  "mediumX": 50,
                  "mediumY": 50,
                  "scale": 3.2,
                  "speed": 0.72
                }
              },
              {
                "type": "Blob",
                "props": {
                  "blendMode": "normal-oklch",
                  "center": {
                    "x": 0.37,
                    "y": 0.7
                  },
                  "colorA": "$c3",
                  "colorB": "$c2",
                  "colorSpace": "oklab",
                  "deformation": 0.6,
                  "highlightColor": "$c2",
                  "highlightIntensity": 0.8,
                  "highlightY": -0.25,
                  "seed": 42,
                  "size": 1,
                  "softness": 0.45,
                  "speed": 1.08
                }
              },
              {
                "type": "WaveDistortion",
                "props": {
                  "angle": 134,
                  "edges": "mirror",
                  "frequency": 4,
                  "speed": 2.43,
                  "strength": 0.25
                }
              }
            ]
          }
        ]
      }
    ]
  },
  {
    "id": "waves",
    "name": "Waves",
    "colors": [
      "#0b1020",
      "#4f46e5",
      "#22d3ee"
    ],
    "components": [
      {
        "type": "SolidColor",
        "props": {
          "color": "$c0"
        }
      },
      {
        "type": "SineWave",
        "props": {
          "amplitude": 0.36,
          "angle": 77,
          "blendMode": "normal-oklch",
          "color": "$c1",
          "frequency": 0.2,
          "position": {
            "x": 0.22,
            "y": 0.27
          },
          "softness": 0.55,
          "speed": 0.27,
          "thickness": 0.72
        }
      },
      {
        "type": "SineWave",
        "props": {
          "amplitude": 0.17,
          "blendMode": "normal-oklab",
          "color": "$c2",
          "frequency": 0.2,
          "position": {
            "x": 0.6,
            "y": 0.51
          },
          "softness": 0.51,
          "speed": 0.45,
          "thickness": 0.53
        }
      },
      {
        "type": "WaveDistortion",
        "props": {
          "angle": 241,
          "frequency": 0.5,
          "speed": 0.18,
          "strength": 1
        }
      },
      {
        "type": "FilmGrain",
        "props": {
          "strength": 0.07
        }
      }
    ]
  },
  {
    "id": "light-rays",
    "name": "Light rays",
    "colors": [
      "#120806",
      "#fb923c",
      "#2a0a06",
      "#ffe7b3"
    ],
    "components": [
      {
        "type": "Godrays",
        "props": {
          "backgroundColor": "$c0",
          "center": {
            "x": 0.52,
            "y": 1
          },
          "intensity": 0.58,
          "rayColor": "$c1",
          "speed": 2
        }
      },
      {
        "type": "FilmGrain",
        "props": {
          "strength": 0.09
        }
      },
      {
        "type": "Tritone",
        "props": {
          "blendMid": 0.4,
          "colorA": "$c2",
          "colorB": "$c1",
          "colorC": "$c3"
        }
      },
      {
        "type": "ZoomBlur",
        "props": {
          "center": {
            "x": 0.58,
            "y": 0.58
          },
          "intensity": 100
        }
      }
    ]
  },
  {
    "id": "holographic",
    "name": "Holographic",
    "colors": [
      "#c4b5fd",
      "#99f6e4",
      "#fbcfe8",
      "#e0f2fe"
    ],
    "components": [
      {
        "type": "Swirl",
        "props": {
          "blend": 59,
          "colorA": "$c0",
          "colorB": "$c1",
          "colorSpace": "oklch",
          "detail": 4.1
        }
      },
      {
        "type": "Blob",
        "props": {
          "center": {
            "x": 0.32,
            "y": 0.38
          },
          "colorA": "$c2",
          "colorB": "$c3",
          "colorSpace": "oklch",
          "deformation": 1,
          "highlightIntensity": 0.8,
          "highlightZ": 0.8,
          "size": 0.75,
          "softness": 1,
          "visible": true
        }
      },
      {
        "type": "WaveDistortion",
        "props": {
          "angle": 172,
          "edges": "mirror",
          "frequency": 30,
          "speed": 4.9,
          "strength": 0.7,
          "visible": true,
          "waveType": "triangle"
        }
      },
      {
        "type": "ChromaticAberration",
        "props": {
          "strength": 0.02,
          "visible": true
        }
      },
      {
        "type": "Sharpness",
        "props": {
          "sharpness": 2
        }
      },
      {
        "type": "FilmGrain",
        "props": {
          "strength": 0.15
        }
      }
    ]
  },
  {
    "id": "halftone",
    "name": "Halftone",
    "colors": [
      "#111827",
      "#f43f5e",
      "#fbbf24",
      "#f9fafb"
    ],
    "components": [
      {
        "type": "FlowingGradient",
        "props": {
          "colorA": "$c0",
          "colorB": "$c1",
          "colorC": "$c2",
          "colorD": "$c3",
          "colorSpace": "oklab",
          "distortion": 0.8,
          "seed": 57
        }
      },
      {
        "type": "Halftone",
        "props": {
          "blendMode": "overlay",
          "frequency": 180,
          "opacity": 0.2,
          "style": "cmyk"
        }
      }
    ]
  }
]
