import { FOLDER_DEFAULT_ITEMS, ISSUE_LEVELS, ISSUE_TYPES } from '@bowerbird/schema'

export const instructions = 'Bowerbird game asset library. Before registering assets, search (bb_search) and inspect them (bb_get). Before registering assets or coining tags, check bb_vocabulary for the vocabulary and library conventions (default stage, folder defaults and ignore rules). Use bb_apply to specify the desired asset information. Repeating the same request makes no extra writes. Preview changes with dryRun first. Each result includes a stage (reference / production / runtime) and review status (pending / approved / rejected / exempt). Stage describes intended use. Check review status for approval. If you omit the stage, the reply explains which default was used and which stage was recorded. Run bb_health before finishing. Agents cannot delete assets.'

const stage = 'Stage describes intended use. reference = reference material (collected inspiration and references outside the project’s own output) | production = intermediate work and source files (concept art, four-view turnarounds, prototypes, high-poly models, project files) | runtime = finished assets actually used in the game (exported models, textures, sprites, icons, sound effects). Check review status for approval, never stage. A runtime asset may still be unapproved.'
const review = 'Review status. exempt = no review (no human review needed) | pending = to review (removes the exemption and preserves any human decision). Only human reviewers can approve (approved) or send back (rejected) an asset. You cannot set those values here. Check review status for approval, never stage.'
const ref = 'Asset GUID or path.'
const param = 'Repeatable name=value parameter.'
const params = 'Parameters as a JSON object.'
const dryRun = 'Preview changes without writing anything.'
const pluginParam = 'Repeatable name=value parameter passed to the format plugin.'
const pluginParams = 'Parameters passed to the format plugin as a JSON object.'
const reviewFilter = 'Review status (pending = to review, approved = approved, rejected = sent back, exempt = no review).'

function list(path: string, description: string, item: string) {
  return { [path]: description, [path + '[]']: item }
}

function relation(path: string) {
  return {
    [path]: 'Relation to another asset.',
    [path + '.type']: 'source (derived from this asset, with update alerts) | reference (consulted only, no update alerts) | uses | belongs, or a plugin relation type.',
    [path + '.to']: 'Target GUID or library-relative path.',
    [path + '.slot']: 'Slot name recorded in the file, such as a texture file name.',
    [path + '.role']: 'Role of the source or reference in production, such as reference image, mask or four-view turnaround (source / reference).',
    [path + '.note']: 'Relation note.'
  }
}

function views(path: string) {
  return {
    [path]: 'Four-view grid as JSON.',
    [path + '.rows']: 'Number of rows (1–8).',
    [path + '.cols']: 'Number of columns (1–8).',
    ...list(path + '.cells', 'View assigned to each cell.', 'View name (front, side, back or top), or null for an empty cell.')
  }
}

const filters = {
  stage: 'Stage (reference, production or runtime).', format: 'Asset format.', name: 'File name or pattern as in name:.',
  review: reviewFilter, issue: 'Integrity issue type.', method: 'Production method.'
}
const filterLists: Record<string, string> = {}
for (const [key, item] of Object.entries(filters)) {
  Object.assign(filterLists, list('filter.' + key, key === 'name' ? 'Match every file name condition.' : 'Match any listed value.', item))
}
for (const [key, item] of Object.entries({ ...filters, folder: 'Folder including subfolders.', by: 'Creator.', modifiedBy: 'Last editor.' })) {
  Object.assign(filterLists, list('filter.not.' + key, 'Exclude matches for any listed value.', item))
}

interface CapabilityText { title: string; summary: string; args: Record<string, string> }

/** Argument paths use [] for array elements and .* for values under arbitrary record keys. */
export const en: Record<string, CapabilityText> = {
  search: {
    title: 'Search',
    summary: 'Search assets. Discarded assets are hidden by default. Use is:discarded to find only discarded assets. Use text queries such as stage:runtime format:model tag:chest tris:<5000 folder:props/ name:chest_*.png review:approved is:issue editor:agent:me batch:<batch-id> red chest. Prefix a key with a minus sign to exclude matches. You can combine exclusions, for example -tag:discarded -folder:explore/ -format:doc. Exclusions work with tag stage format folder name review is by editor method. Use name: to match file names. Plain text matches anywhere in the name. With * or ?, the pattern must match the entire file name.',
    args: {
      ...list('query', 'Query in text syntax.', 'Query term.'),
      filter: 'Structured filter (JSON). Overrides conditions with the same keys in the text query. Set discarded to exclude (default), only (discarded assets only) or include (all assets). The name array uses name: syntax and every entry must match. Under not, stage format folder name review issue by modifiedBy method are arrays. A match for any value excludes the asset. Use tags.none to exclude tags.',
      ...filterLists,
      'filter.tags': 'Tag conditions.',
      ...list('filter.tags.all', 'Require every tag.', 'Required tag.'),
      ...list('filter.tags.any', 'Require at least one tag.', 'Alternative tag.'),
      ...list('filter.tags.none', 'Exclude assets with any listed tag.', 'Excluded tag.'),
      'filter.folder': 'Library-relative folder, including subfolders by default.',
      'filter.folderExact': 'Match only this folder.',
      'filter.discarded': 'exclude hides discarded assets by default, only finds discarded assets, and include shows both. An explicit ids list bypasses the default exclusion.',
      'filter.hasIssues': 'Whether the asset has errors or warnings.',
      'filter.tech': 'Comparisons by plugin-defined technical property.',
      'filter.tech.*': 'Conditions on this property.',
      'filter.tech.*.eq': 'Equal to this value.', 'filter.tech.*.gte': 'At least this value.', 'filter.tech.*.lte': 'At most this value.',
      'filter.tech.*.gt': 'Greater than this value.', 'filter.tech.*.lt': 'Less than this value.',
      'filter.relation': 'Match a relation.', 'filter.relation.type': 'Relation type.', 'filter.relation.to': 'Other asset.',
      'filter.relation.direction': 'out (default) goes from this asset to the other asset. in reverses the direction.',
      'filter.created': 'Creation time range.', 'filter.created.after': 'Created after this time.', 'filter.created.before': 'Created before this time.',
      'filter.modified': 'Modification time range.', 'filter.modified.after': 'Modified after this time.', 'filter.modified.before': 'Modified before this time.',
      'filter.by': 'Creator or actor category.', 'filter.modifiedBy': 'Last editor of the asset information or actor category.',
      'filter.batch': 'Provenance batch ID.', 'filter.includeAuxiliary': 'Include auxiliary assets.',
      'filter.humanTagsOnly': 'Use only human tags.', 'filter.inTrash': 'Whether the asset is in the trash.',
      ...list('filter.ids', 'Restrict results to these assets.', 'Asset GUID.'),
      'filter.untagged': 'Match assets without human or AI tags.', 'filter.similarTo': 'Example asset for semantic search.',
      'filter.not': 'Exclude assets matching any listed value.',
      sort: 'Sort order.', limit: 'Maximum results to return (default 50).', cursor: 'Cursor for the next page.'
    }
  },
  get: {
    title: 'Asset details',
    summary: 'Get discard status, technical information, provenance, relations in both directions, issues and an agent summary for one asset. Set image to true to include an overview image (MCP).',
    args: { ref, image: 'Include the overview image (only MCP can display it).' }
  },
  trace: {
    title: 'Trace relations',
    summary: 'Follow relations up to see where an asset came from or down to see what was made with it. By default, follow both source and reference relations. Each asset includes its provenance and discard status.',
    args: { ref, direction: 'Direction (default up).', ...list('types', 'Relation types, repeated or comma-separated (default source,reference).', 'Relation type.'), depth: 'Maximum depth (default 5).' }
  },
  add: {
    title: 'Register files',
    summary: 'Register files. Upload files from outside the library and register existing library files in place. You can also specify stage, tags, description, sources, references and provenance. Files registered together share a batch ID. Registering a file again writes only differences. If you omit stage, the reply explains which default was used and which stage was recorded. See vocabulary for library defaults.',
    args: {
      ...list('files', 'File paths on this computer.', 'Local file path.'),
      folder: 'Upload folder relative to the library root.', name: 'File name to write when registering a single file.',
      stage: stage + ' If omitted, the folder default applies. If no folder sets one, the library default applies. The reply reports the recorded stage.',
      ...list('tags', 'Tags, repeated or comma-separated.', 'Tag to assign.'), description: 'Asset description.', review,
      ...list('source', 'Assets this work derives from (GUID or path). Repeatable. Changes trigger alerts.', ref),
      ...list('reference', 'Assets consulted only as references (GUID or path). Repeatable. Changes do not trigger alerts.', ref),
      role: 'Role of the source or reference in production, such as reference image or prototype.',
      relations: 'Additional relations as a JSON array.', ...relation('relations[]'),
      method: 'Production method, such as ai-generate, manual or slice (default ai-generate when a prompt is supplied).',
      tool: 'Tool used.', prompt: 'Generation prompt.',
      ...list('param', 'Repeatable name=value production parameters, for example model=gpt-image-1 size=1024x1536.', param),
      params: 'Production parameters as a JSON object.', note: 'Provenance note.',
      batch: 'Batch ID (automatically generated by default for multiple files).', ...views('views'),
      onConflict: 'If the upload folder already contains the file name, choose replace | keep-both | skip.'
    }
  },
  apply: {
    title: 'Apply desired state',
    summary: 'Specify the desired stage, tags, description, discard status, provenance, sources, references, four-view grid and custom fields. Only differences are written. Repeating the same manifest makes no extra writes. Set discarded to true to discard, false to undo, or { "note": "…" } to discard with a note. Individual entries can fail while others succeed. With dryRun, compare only and write nothing. If recording information for the first time without a stage, the reply explains which default was used and which stage was recorded. It also flags stages that differ from the folder default. The CLI reads a JSONL manifest (one entry per line) or a JSON array. Use - for standard input.',
    args: {
      file: 'JSONL or JSON manifest file. Use - for standard input.', dryRun,
      ...list('items', 'Manifest as a JSON array. Identify each asset by id or path.', 'Desired information for one asset.'),
      'items[].id': 'Asset GUID. Alternatively, use path.', 'items[].path': 'Library-relative path or local path to a file in the library.',
      'items[].stage': stage + ' Omit to leave unchanged. When first recording information for a file without specifying a stage, the folder default applies and the reply explains it.',
      'items[].tags': 'Tags to include or exclude.',
      ...list('items[].tags.add', 'Ensure these tags are present.', 'Tag to add.'),
      ...list('items[].tags.remove', 'Ensure these tags are absent.', 'Tag to remove.'),
      'items[].description': 'Asset description, or null to clear.', 'items[].review': review,
      'items[].discarded': 'Use true to discard, false to undo, or { note } to discard with a note.',
      'items[].discarded.note': 'Note on why the asset was discarded.',
      'items[].provenance': 'How the asset was made. Use null to clear.',
      'items[].provenance.method': 'Production method (ai-generate | manual | slice | render | export | convert | copy | other | <plugin-id>/<name>).',
      'items[].provenance.tool': 'Tool used.', 'items[].provenance.prompt': 'Generation prompt.',
      'items[].provenance.params': 'Standard keys are model, seed and negativePrompt. For slices use rect: [x, y, w, h].',
      'items[].provenance.batch': 'Batch ID shared by outputs of the same run.', 'items[].provenance.note': 'Provenance note.',
      'items[].relations': 'Relations to add or remove.', 'items[].relations.add': 'Relations to ensure are present.',
      ...relation('items[].relations.add[]'),
      ...list('items[].relations.remove', 'Relations to ensure are absent.', 'Relation to remove.'),
      'items[].relations.remove[].type': 'Relation type.', 'items[].relations.remove[].to': 'Target GUID or library-relative path.',
      'items[].relations.remove[].slot': 'Slot name recorded in the file.', ...views('items[].views'),
      'items[].fields': 'Custom fields by namespace.', 'items[].auxiliary': 'Whether this is an auxiliary asset.'
    }
  },
  tag: {
    title: 'Edit tags', summary: 'Add or remove tags on assets. Write only differences.',
    args: {
      ...list('refs', 'Asset GUIDs or paths.', ref),
      ...list('add', 'Tags to add, repeated or comma-separated.', 'Tag to add.'),
      ...list('remove', 'Tags to remove, repeated or comma-separated.', 'Tag to remove.')
    }
  },
  retarget: {
    title: 'Change relation targets', summary: 'Redirect all relations pointing to one asset to another asset. Preview only by default. Execute only when apply=true.',
    args: {
      from: 'Original target (GUID or path).', to: 'New target (GUID or path).',
      ...list('types', 'Change only these relation types.', 'Relation type.'), apply: 'Execute the changes (preview only by default).'
    }
  },
  export: {
    title: 'Export files',
    summary: 'Locate asset files. On the server computer, get local paths. Elsewhere, get download URLs. Set the to parameter to copy assets to that directory. Set withDeps to include dependencies under the names recorded in the files.',
    args: { ...list('refs', 'Asset GUIDs or paths.', ref), to: 'Destination directory.', withDeps: 'Include dependencies such as model textures.', flat: 'Omit the folder structure.' }
  },
  render: {
    title: 'Render images',
    summary: 'Render one PNG or a sequence of PNG frames for an asset using the viewer code in a headless browser on this computer. This is read-only for the library. It registers nothing and leaves thumbnails unchanged. The whole sequence renders in one page. Each frame is written to disk as soon as it is ready. For multiple frames, <name>.frames.json also records each file, time, shot and camera. The format plugin receives params. Model and scene plugins accept lookdev, camera (saved camera), view (front | three-quarter | side | back | top), projection, clip, time (seconds, drives animation and shader time), channel, background, frames (1..10000 consecutive frames), fps, range (a scene timeline interval) and shot (shot name). For a scene, use the camera object path such as Cameras/wide, or just its name if only one object has that name. For a single model, use the camera name. Do not combine camera with view or projection. Without out, MCP returns images directly, up to 24 frames. More frames require out.',
    args: {
      ref, size: 'Widthxheight or one number for a square. Defaults to 1024x1024. Scenes may use their own default size.',
      out: 'Local file path or existing directory. A trailing / also denotes a directory and uses the default name inside it. Defaults to <asset-name>-<camera|view|render>.png in the current directory. Multiple frames add a sequence number starting at -000 and a <name>.frames.json file.',
      ...list('param', pluginParam + ' For example, camera=lakeside or frames=24.', pluginParam),
      params: pluginParams + ' For example, {"camera":"lakeside","lookdev":"builtin:studio"}.'
    }
  },
  build: {
    title: 'Build outputs',
    summary: 'Writes to the library. Registers or replaces generated files alongside this asset and deletes nothing. Uses the format plugin’s web code in a headless browser on this computer to build one or more output files from an asset, such as a GLB from a model source. Scans the asset’s folder first. If no file with the same name exists, registers the output with a source relation to this asset, the same belongs relations and <plugin-id>/build provenance. If the existing file was generated from this asset, replaces it only when the content differs and updates the fingerprint on the source relation. If it came from elsewhere, writes nothing to that file and reports an error. Passes params unchanged to the format plugin. Use bb render to preview without writing to the library.',
    args: { ref, ...list('param', pluginParam, pluginParam), params: pluginParams }
  },
  health: {
    title: 'Integrity issues',
    summary: 'Run this check before finishing. Lists integrity issues including broken references, missing files, duplicate GUIDs, upstream changes, processing failures and missing plugins. A note at the end lists assets whose stage differs from the folder default. These differences are informational only. The note is omitted when type is supplied or level excludes info.',
    args: {
      ...list('type', 'Repeatable issue type. Choices include ' + ISSUE_TYPES.join(' ') + '.', 'Issue type.'),
      ...list('level', 'Repeatable severity level. Choose from ' + ISSUE_LEVELS.join(' ') + '.', 'Severity level.'),
      ref: 'Only show issues for this asset (GUID or path).',
      includeDiscarded: 'Include issues on discarded assets.'
    }
  },
  resolve: {
    title: 'Resolve issues',
    summary: 'Apply an action to each issue by ID or to visible issues of one type. For example, --type stale-upstream --action acknowledge marks visible upstream changes as reviewed.',
    args: {
      ...list('ids', 'Issue IDs listed by bb health.', 'Issue ID.'), type: 'Visible issues of this type.',
      includeDiscarded: 'When resolving by type, also include issues on discarded assets.',
      action: 'Action such as acknowledge, ignore, remove-relation or confirm.', params: 'Action parameters as JSON.'
    }
  },
  changes: {
    title: 'My changes',
    summary: 'List assets whose information was last edited by a given actor and the files to commit (each asset file and its .bmeta). Filters by last editor and time. Excludes assets without a metadata file.',
    args: { by: 'Actor, for example agent:me. Use agent alone to match all agents. Defaults to the current actor.', since: 'Start time in ISO format or today / week / month.', folder: 'Only this folder.' }
  },
  rescan: {
    title: 'Scan', summary: 'Scan the library or one folder to pick up external changes.',
    args: { path: 'Scan only this folder (library-relative path).' }
  },
  'version-store': {
    title: 'Version store status',
    summary: 'Show the library’s version plugin, its status (uncommitted changes, merge conflicts and server connectivity), why the last attempt to save a version failed and whether sync is available.',
    args: {}
  },
  sync: {
    title: 'Sync versions',
    summary: 'Sync the version store with its server. Pull when only the server has new versions. Push when only this computer has new versions. When both do, take no action and explain how to merge. Commit any pending changes first. Only server-hosted version stores can sync.',
    args: {}
  },
  rm: {
    title: 'Move to trash', summary: 'Move assets (files and .bmeta) to the trash. Cleanup rewires sources, removes references and skips discarded assets still in use unless you specify --force.',
    args: {
      ...list('refs', 'Asset GUIDs or paths. Use --discarded --all to clean all discarded assets.', ref),
      discarded: 'Clean discarded assets only. Optionally restrict the selection by GUID or path.',
      all: 'With --discarded, clean all discarded assets. Cannot be combined with asset IDs or paths.',
      dryRun: 'With --discarded, preview cleanup without writing anything.',
      force: 'Move assets to the trash even when referenced.'
    }
  },
  untrack: {
    title: 'Remove from library',
    summary: 'Remove assets from the library while leaving the files in place. Move each .bmeta to the trash (recoverable). The original file remains visible as an unregistered file. Add it to .bbignore to hide it.',
    args: { ...list('refs', 'Asset GUIDs or paths.', ref) }
  },
  create: {
    title: 'Create assets',
    summary: 'Generate assets with a creator plugin. Omit the creator to list available creators. Supply one to start a run (supports --delivery auto|pick, --wait, --dry-run and --replace). Supply job to check progress or combine it with --pick to select candidates.',
    args: {
      creator: 'Creator ID (plugin-id:creator).', ...list('param', param, param), params,
      ...list('input', 'Repeatable input in the form role=asset (GUID or path) or role=candidate://jobID/candidateID. Candidates are finalized before the run.', 'Input role and asset or candidate.'),
      folder: 'Output folder.', delivery: 'Delivery mode. auto registers outputs immediately for review. pick stages candidates for selection.',
      replace: 'Replace the contents of an existing asset (GUID or path), preserving its GUID.',
      dryRun: 'Only validate parameters and return a redacted request preview. Do not call external services.',
      wait: 'Return when the job finishes, awaits selection or fails.', job: 'Job ID to inspect or act on.',
      ...list('pick', 'Use with job to select candidate IDs (cid) for registration. Repeatable.', 'Candidate ID (cid).'),
      discardOthers: 'Use with pick to clean up unselected temporary candidate files after registration.'
    }
  },
  action: {
    title: 'Run an action',
    summary: 'Run a plugin action on selected assets. Omit the action to list actions available for these assets. Supply one to start a run. The kernel registers the outputs.',
    args: { action: 'Action ID (plugin-id:action).', target: 'Target asset required by the action (GUID or path).', ...list('refs', 'Selected assets (GUID or path). Repeatable.', ref), ...list('param', param, param), params }
  },
  vocabulary: {
    title: 'Vocabulary and conventions',
    summary: 'Inspect library vocabulary and conventions. See the meanings of stages and review statuses, formats, relation types, tags with usage counts, production methods and design objects. Check the library default stage, folder defaults (stage, review exemption and tags, including inherited values) and ignore rules. Check here before registering assets or coining new tags.',
    args: {}
  },
  folder: {
    title: 'Folder defaults',
    summary: 'Inspect or set folder defaults for new files (stage, review exemption and tags). Supply only a folder to read its own settings, effective inherited settings and the number of assets whose stage differs from the default. Supply stage / review / tags to set the folder’s own defaults. Only differences are written. Defaults apply once when a file is first seen. Changing them leaves existing assets unchanged unless you specify applyToExisting. With dryRun, compare only and write nothing.',
    args: {
      path: 'Library-relative folder path. Use . for the library root.', stage: 'Default stage for new files in this folder. ' + stage,
      review: 'Default review exemption. exempt = no review for new files in this folder. pending = review required, overriding a parent folder’s exemption.',
      ...list('tags', 'Replace the entire set of default tags.', 'Default tag.'),
      ...list('clear', 'Stop setting these defaults here and inherit them from the parent folder. Choose from ' + FOLDER_DEFAULT_ITEMS.join(' ') + '.', 'Default to inherit.'),
      applyToExisting: 'Apply the effective defaults of each asset’s own folder to existing assets, including those in subfolders. Set the default stage. Only add default tags, never remove tags. Grant exemptions only to assets with no human decision ever. Keep approvals and send-backs unchanged, even decisions on older content. The reply reports how many assets changed.',
      ...list('only', 'Apply only these defaults to existing assets (all three by default). Choose from ' + FOLDER_DEFAULT_ITEMS.join(' ') + '.', 'Default to apply.'),
      dryRun: dryRun + ' Both folder settings and assets stay unchanged.'
    }
  }
}
