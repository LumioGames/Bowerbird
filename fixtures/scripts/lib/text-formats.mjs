// Sample source and config files for the document plugin's plain-text formats (ADR-093): shaders, YAML, TOML, INI,
// CSV, XML — written here as text, in the world of the「星落镇」sample library. `looks/` holds a LookDev preset
// (ADR-075) and the shader file it names, so tests can check that the model plugin still reads both by their library
// paths after the document plugin claims them. Deterministic; nothing here comes from a real project.

/** `looks/town-toon.glsl` — a custom LookDev shader: one sky light, one sun, a stepped diffuse and a rim. */
export const TOON_GLSL = `// 星落镇 · 卡通着色：一层天光托底，一盏太阳，漫反射分三档，边缘提一圈亮边。
// 数值由同目录的 town-day.lookdev.json 给，着色本身不认引擎。
uniform vec3 toonSky;
uniform vec3 toonGround;
uniform float toonSkyStrength;
uniform vec3 toonSunColor;
uniform float toonSunStrength;
uniform vec3 toonSunDir;
uniform float toonSteps;
uniform float toonRim;

/* 把 0..1 的受光量压成几档 */
float toonBand(float lit) {
  return floor(lit * toonSteps + 0.5) / toonSteps;
}

vec3 toonShade(vec3 baseColor, vec3 normal, vec3 viewDir) {
  float up = normal.y * 0.5 + 0.5;
  vec3 ambient = mix(toonGround, toonSky, up) * toonSkyStrength;
  float lit = toonBand(max(dot(normal, -normalize(toonSunDir)), 0.0));
  float rim = pow(1.0 - max(dot(normal, viewDir), 0.0), 3.0) * toonRim;
  return baseColor * (ambient + toonSunColor * toonSunStrength * lit) + vec3(rim);
}
`

/** `looks/town-day.lookdev.json` — the LookDev preset that uses the shader above (same folder). */
export const TOWN_DAY_LOOKDEV = JSON.stringify({
  bowerbird: 'lookdev',
  version: 1,
  name: '星落镇 · 白天',
  space: 'gamma',
  coordinates: 'gltf',
  lights: [
    { id: 'sky', type: 'hemisphere', sky: '#FFF8EA', ground: '#B7C4A0', strength: 0.7 },
    { id: 'sun', type: 'sun', color: '#FFE9C4', strength: 1.1, direction: [0.4, -1, -0.35] }
  ],
  shading: {
    default: {
      shader: { file: 'town-toon.glsl', entry: 'toonShade', inputs: ['baseColor', 'normal', 'viewDir'], space: 'gamma' },
      params: {
        toonSky: { from: 'sky.sky' }, toonGround: { from: 'sky.ground' }, toonSkyStrength: { from: 'sky.strength' },
        toonSunColor: { from: 'sun.color' }, toonSunStrength: { from: 'sun.strength' }, toonSunDir: { from: 'sun.direction' },
        toonSteps: 3, toonRim: 0.25
      }
    }
  },
  background: { type: 'transparent' }
}, null, 2) + '\n'

/** `shaders/outline.vert` — a GLSL vertex stage. */
export const OUTLINE_VERT = `#version 300 es
// 描边：沿法线把顶点往外推一点
precision highp float;

in vec3 position;
in vec3 normal;
uniform mat4 modelViewProjection;
uniform float outlineWidth; // 米

void main() {
  vec3 pushed = position + normalize(normal) * outlineWidth;
  gl_Position = modelViewProjection * vec4(pushed, 1.0);
}
`

/** `shaders/outline.frag` — the matching fragment stage. */
export const OUTLINE_FRAG = `#version 300 es
precision mediump float;

uniform vec4 outlineColor;
out vec4 fragColor;

void main() {
  fragColor = outlineColor;
}
`

/** `shaders/water.hlsl` */
export const WATER_HLSL = `// 河面：两层法线滚动，按深度混合浅水和深水的颜色
Texture2D NormalMap : register(t0);
SamplerState LinearWrap : register(s0);

cbuffer Water : register(b0) {
  float4 ShallowColor;
  float4 DeepColor;
  float2 Scroll;
  float  Time;
};

float4 PSMain(float4 pos : SV_Position, float2 uv : TEXCOORD0, float depth : TEXCOORD1) : SV_Target {
  float3 n1 = NormalMap.Sample(LinearWrap, uv + Scroll * Time).xyz;
  float3 n2 = NormalMap.Sample(LinearWrap, uv * 1.7 - Scroll * Time * 0.6).xyz;
  float ripple = dot(normalize(n1 + n2 - 1.0), float3(0, 0, 1));
  return lerp(ShallowColor, DeepColor, saturate(depth)) * (0.85 + 0.15 * ripple);
}
`

/** `shaders/fog.wgsl` */
export const FOG_WGSL = `// 远景雾：按距离把颜色推向雾色
struct Fog {
  color: vec3f,
  density: f32,
}

@group(0) @binding(0) var<uniform> fog: Fog;

fn apply_fog(color: vec3f, distance: f32) -> vec3f {
  let amount = 1.0 - exp(-distance * fog.density);
  return mix(color, fog.color, clamp(amount, 0.0, 1.0));
}
`

/** `shaders/grass.shader` — Unity ShaderLab. */
export const GRASS_SHADER = `Shader "Xingluo/Grass"
{
  Properties
  {
    _MainTex ("Base Color", 2D) = "white" {}
    _Sway ("Sway", Range(0, 1)) = 0.3
  }
  SubShader
  {
    Tags { "RenderType" = "Opaque" }
    Pass
    {
      HLSLPROGRAM
      #pragma vertex vert
      #pragma fragment frag
      // 顶点随风摆动，根部不动
      float _Sway;
      ENDHLSL
    }
  }
}
`

/** `shaders/dissolve.gdshader` — Godot. */
export const DISSOLVE_GDSHADER = `shader_type spatial;
render_mode cull_disabled;

uniform sampler2D noise;
uniform float amount : hint_range(0.0, 1.0) = 0.0;

void fragment() {
  float n = texture(noise, UV).r;
  if (n < amount) {
    discard;
  }
  ALBEDO = vec3(1.0, 0.82, 0.4);
}
`

/** `config/export.yaml` */
export const EXPORT_YAML = `# 星落镇 · 导出设置
version: 2
default_format: glb
textures:
  max_size: 2048
  compress: true
  suffixes: [basecolor, normal, orm]
targets:
  - name: mobile
    scale: 0.5
    formats: ["glb", "ktx2"]
  - name: desktop
    scale: 1
    notes: "原尺寸导出"   # 不压缩贴图
`

/** `config/build.toml` */
export const BUILD_TOML = `# 打包配置
title = "星落镇"
release = 2026-11-25

[paths]
assets = "props"
output = 'build/out'

[[bundle]]
name = "chest"
include = ["chest.glb", "chest_basecolor.png"]
compress = true
max_mb = 12.5
`

/** `config/settings.ini` */
export const SETTINGS_INI = `; 预览窗口
[window]
width = 1280
height = 720
fullscreen = false

[audio]
master = 0.8
device = "默认输出"
`

/** `config/engine.cfg` */
export const ENGINE_CFG = `# 引擎启动参数
renderer=forward
shadows=on
max_fps=60
`

/** `data/items.csv` */
export const ITEMS_CSV = `id,name,rarity,price
potion_small,小瓶药水,common,12
potion_large,大瓶药水,uncommon,40
lantern,提灯,common,25
chest_key,"宝箱钥匙, 铜",rare,120
`

/** `data/drops.tsv` */
export const DROPS_TSV = `enemy\titem\tchance
slime\tpotion_small\t0.35
guard\tlantern\t0.05
`

/** `data/dialogue.xml` */
export const DIALOGUE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!-- 杂货铺老板的对话 -->
<dialogue npc="merchant" start="greet">
  <line id="greet" next="offer">欢迎光临，今天想看点什么？</line>
  <line id="offer">
    <choice goto="buy">看看货架</choice>
    <choice goto="bye" hidden="false">下次再来</choice>
  </line>
  <text><![CDATA[价格 < 100 的都在左边]]></text>
</dialogue>
`

/** `data/packed.cfg` — binary content behind a text extension: no plugin reads it (it has NUL bytes). */
export const PACKED_CFG = new Uint8Array([0x42, 0x50, 0x4b, 0x01, 0x00, 0x00, 0x00, 0x10, 0x00, 0x7f, 0x03, 0x00, 0xff, 0xfe, 0x00, 0x01])

/**
 * Every sample by its library path, in the order they are written. `as` is how the document plugin shows the file:
 * the type mark of its grid cell, or null when it must stay an unknown format.
 */
export const TEXT_FORMAT_FILES = [
  { path: 'looks/town-toon.glsl', data: TOON_GLSL, as: 'GLSL' },
  { path: 'looks/town-day.lookdev.json', data: TOWN_DAY_LOOKDEV, as: 'JSON' },
  { path: 'shaders/outline.vert', data: OUTLINE_VERT, as: 'GLSL' },
  { path: 'shaders/outline.frag', data: OUTLINE_FRAG, as: 'GLSL' },
  { path: 'shaders/water.hlsl', data: WATER_HLSL, as: 'HLSL' },
  { path: 'shaders/fog.wgsl', data: FOG_WGSL, as: 'WGSL' },
  { path: 'shaders/grass.shader', data: GRASS_SHADER, as: 'SHADER' },
  { path: 'shaders/dissolve.gdshader', data: DISSOLVE_GDSHADER, as: 'GDSHADER' },
  { path: 'config/export.yaml', data: EXPORT_YAML, as: 'YAML' },
  { path: 'config/build.toml', data: BUILD_TOML, as: 'TOML' },
  { path: 'config/settings.ini', data: SETTINGS_INI, as: 'INI' },
  { path: 'config/engine.cfg', data: ENGINE_CFG, as: 'CFG' },
  { path: 'data/items.csv', data: ITEMS_CSV, as: 'CSV' },
  { path: 'data/drops.tsv', data: DROPS_TSV, as: 'TSV' },
  { path: 'data/dialogue.xml', data: DIALOGUE_XML, as: 'XML' },
  { path: 'data/packed.cfg', data: PACKED_CFG, as: null }
]
