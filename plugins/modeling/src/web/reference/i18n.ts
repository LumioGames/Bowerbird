/**
 * The words of the design sheet's browser half (reference/): the check `sheet-consistency` as the shell shows it
 * (check.ts) and the names of the four views. Merged into the plugin's dictionary by ../i18n.ts. Chinese is the
 * source; English must have every key, with the same placeholders (../__tests__/i18n.test.ts checks). The Chinese
 * sentences are the server's own (server/sheet/validator.ts): keep them the same words.
 */
export const ZH = {
  'reference.view.front': '正面',
  'reference.view.side': '侧面',
  'reference.view.back': '背面',
  'reference.view.top': '顶面',
  'reference.sep': '、',
  'reference.problemSep': '；',
  // the rules' names
  'reference.check.sheet-height': '四视图各格的高',
  'reference.check.sheet-width': '四视图各格的宽',
  'reference.check.sheet-depth': '四视图各格的深',
  'reference.check.sheet-parts-list': 'ID 图的部件清单',
  'reference.check.sheet-id-colors': 'ID 图的颜色',
  'reference.check.sheet-id-outline': 'ID 图和四视图的轮廓',
  // heights, widths, depths
  'reference.tolerance': '容差 {px} 像素（图形高的 {percent}%）',
  'reference.heights': '{views}里图形的高',
  'reference.widths': '{views}里图形的宽',
  'reference.depths': '侧面图形的宽和顶面图形的高',
  'reference.entry': '{view} {value} 像素',
  'reference.sideWidth': '侧面的宽 {value} 像素',
  'reference.topHeight': '顶面的高 {value} 像素',
  'reference.spreadPass': '{subject}一致：{list}，相差 {spread} 像素，不超过{tolerance}',
  'reference.spreadWarn': '{subject}相差 {spread} 像素，超过{tolerance}：{list}',
  // the parts list
  'reference.listPass': '部件清单 {n} 项都合格',
  'reference.listWarn': '部件清单有 {n} 处问题：{problems}',
  // the colours
  'reference.colorsPass': '清单里 {n} 种颜色都在图上{most}',
  'reference.colorsMost': '，清单外的颜色最多占{view}图形的 {share}',
  'reference.colorsNoneOff': '，没有清单外的颜色',
  'reference.colorsMissingOne': '清单里有 1 种颜色在哪一格都找不到：{names}',
  'reference.colorsMissing': '清单里有 {n} 种颜色在哪一格都找不到：{names}',
  'reference.colorsOver': '清单外的颜色超过图形的 {limit}：{views}',
  'reference.colorsOverView': '{view} {share}（{unlisted} / {pixels} 像素）',
  // the outline
  'reference.outlinePass': '和四视图各格的图形对得上：最多差 {px} 像素，不超过{tolerance}',
  'reference.outlineWarn': '和四视图的图形对不上：{views}，{tolerance}',
  'reference.outlineOff': '{view}差 {px} 像素',
  'reference.outlineOnlyIdMap': '{view}只有 ID 图上画了东西',
  'reference.outlineOnlyTurnaround': '{view}只有四视图上画了东西'
}

export const EN: Record<keyof typeof ZH, string> = {
  'reference.view.front': 'front',
  'reference.view.side': 'side',
  'reference.view.back': 'back',
  'reference.view.top': 'top',
  'reference.sep': ', ',
  'reference.problemSep': '; ',
  'reference.check.sheet-height': 'Turnaround heights',
  'reference.check.sheet-width': 'Turnaround widths',
  'reference.check.sheet-depth': 'Turnaround depths',
  'reference.check.sheet-parts-list': 'ID map parts list',
  'reference.check.sheet-id-colors': 'ID map colours',
  'reference.check.sheet-id-outline': 'ID map against the turnaround',
  'reference.tolerance': 'the tolerance of {px} px ({percent}% of the figure height)',
  'reference.heights': 'Figure heights in {views}',
  'reference.widths': 'Figure widths in {views}',
  'reference.depths': 'The side figure\'s width and the top figure\'s height',
  'reference.entry': '{view} {value} px',
  'reference.sideWidth': 'side width {value} px',
  'reference.topHeight': 'top height {value} px',
  'reference.spreadPass': '{subject} agree: {list}, {spread} px apart, within {tolerance}',
  'reference.spreadWarn': '{subject} are {spread} px apart, over {tolerance}: {list}',
  'reference.listPass': 'All {n} entries of the parts list are right',
  'reference.listWarn': 'The parts list has {n} problems: {problems}',
  'reference.colorsPass': 'All {n} colours of the list are on the picture{most}',
  'reference.colorsMost': ', colours off the list at most {share} of the {view} figure',
  'reference.colorsNoneOff': ', no colours off the list',
  'reference.colorsMissingOne': '1 colour of the list is in no cell: {names}',
  'reference.colorsMissing': '{n} colours of the list are in no cell: {names}',
  'reference.colorsOver': 'colours off the list are over {limit} of the figure: {views}',
  'reference.colorsOverView': '{view} {share} ({unlisted} / {pixels} px)',
  'reference.outlinePass': 'Lines up with the turnaround\'s figure in every cell: at most {px} px off, within {tolerance}',
  'reference.outlineWarn': 'Does not line up with the turnaround\'s figures: {views}; {tolerance}',
  'reference.outlineOff': '{view} {px} px off',
  'reference.outlineOnlyIdMap': '{view}: only the ID map has a figure',
  'reference.outlineOnlyTurnaround': '{view}: only the turnaround has a figure'
}
