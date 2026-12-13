/**
 * The words of the 3D view (scene/), merged into the plugin's dictionary by ../i18n.ts.
 * Chinese is the source; English must have every key, with the same placeholders (../__tests__/i18n.test.ts checks).
 */
export const ZH = {
  'scene.view.front': '正',
  'scene.view.side': '侧',
  'scene.view.back': '背',
  'scene.view.top': '顶',
  'scene.view.persp': '斜',
  'scene.err.noPart': '模型 {model} 里没有叫 {part} 的部件，现有的部件是 {parts}',
  'scene.err.noParts': '模型 {model} 里没有叫 {part} 的部件：这个模型一个部件都没有',
  'scene.sep': '、'
}

export const EN: Record<keyof typeof ZH, string> = {
  'scene.view.front': 'Front',
  'scene.view.side': 'Side',
  'scene.view.back': 'Back',
  'scene.view.top': 'Top',
  'scene.view.persp': 'Perspective',
  'scene.err.noPart': 'Model {model} has no part named {part}; its parts are {parts}',
  'scene.err.noParts': 'Model {model} has no part named {part}: it has no parts at all',
  'scene.sep': ', '
}
