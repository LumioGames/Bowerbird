import * as React from 'react'
import { Button, defineMessages, defineWebPlugin, useMessages, useShell } from '@bowerbird/plugin-sdk/web'

const messages = defineMessages({
  'zh-CN': {
    skipped: '已跳过 {count} 项无法读取的回收站记录。',
    usage: '占用 {size}，共 {count} 份不同的文件内容', refresh: '刷新', clean: '清理旧版本…', confirm: '清理旧版本？',
    warning: '每个文件只保留最新的快照。删除的内容将无法预览、对比或恢复。资产文件和版本记录都会保留。',
    remove: '清理旧版本', failed: '无法读取或清理快照，请重试。'
  },
  en: {
    skipped: 'Skipped {count} unreadable trash entries.',
    usage: '{size} used by {count} unique files', refresh: 'Refresh', clean: 'Clean up old versions…', confirm: 'Clean up old versions?',
    warning: 'Only the latest snapshot of each file will remain. Deleted content can no longer be previewed, compared or restored. Asset files and version records will be kept.',
    remove: 'Clean up old versions', failed: 'Could not read or clean up snapshots. Please try again.'
  },
  ja: {
    skipped: '読み取れないごみ箱の項目を {count} 件スキップしました。',
    usage: '使用量 {size}、重複を除くファイル数 {count}', refresh: '更新', clean: '古いバージョンを削除…', confirm: '古いバージョンを削除しますか？',
    warning: '各ファイルの最新のスナップショットだけを残します。削除した内容はプレビュー、比較、復元できません。アセットファイルとバージョン履歴は残ります。',
    remove: '古いバージョンを削除', failed: 'スナップショットの読み込みまたは削除ができません。もう一度お試しください。'
  },
  ko: {
    skipped: '읽을 수 없는 휴지통 항목 {count}개를 건너뛰었습니다.',
    usage: '중복 제외 파일 {count}개에 {size} 사용 중', refresh: '새로 고침', clean: '이전 버전 정리…', confirm: '이전 버전을 정리할까요?',
    warning: '각 파일의 최신 스냅샷만 남깁니다. 삭제한 내용은 미리 보기, 비교 또는 복원할 수 없습니다. 에셋 파일과 버전 기록은 유지됩니다.',
    remove: '이전 버전 정리', failed: '스냅샷을 읽거나 정리할 수 없습니다. 다시 시도하세요.'
  }
})

type Usage = { bytes: number; objects: number; old: number; skipped: number }

function formatBytes(bytes: number, locale: string) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++ }
  return bytes.toLocaleString(locale, { maximumFractionDigits: 1 }) + ' ' + units[i]
}

function Storage() {
  const shell = useShell()
  const m = useMessages(messages)
  const [usage, setUsage] = React.useState<Usage>()
  const [busy, setBusy] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const library = shell.library.id
  const request = React.useCallback(async (clean: boolean, signal?: AbortSignal) => {
    setBusy(true)
    setFailed(false)
    try {
      const data = await shell.api.json<Usage>(clean ? 'POST' : 'GET', '/plugins/bowerbird.version-snapshot/' + (clean ? 'cleanup' : 'usage'),
        { query: { library }, ...(clean ? { body: {} } : {}), signal })
      if (!signal?.aborted) setUsage(data)
    } catch { if (!signal?.aborted) setFailed(true) }
    finally { if (!signal?.aborted) setBusy(false) }
  }, [shell.api, library])
  React.useEffect(() => {
    const controller = new AbortController()
    void request(false, controller.signal)
    return () => controller.abort()
  }, [request])
  const clean = async () => {
    if (await shell.confirm({ title: m('confirm'), body: m('warning'), confirmLabel: m('remove'), danger: true })) await request(true)
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-[12px]">
      <span className="grow text-ink-2" role="status" aria-busy={busy}>
        {usage ? m('usage', { size: formatBytes(usage.bytes, shell.locale), count: usage.objects }) : busy ? '…' : null}
      </span>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void request(false)}>{m('refresh')}</Button>
      <Button size="sm" disabled={busy || !usage?.old} onClick={() => void clean()}>{m('clean')}</Button>
      {!!usage?.skipped && <span className="w-full text-ink-2">{m('skipped', { count: usage.skipped })}</span>}
      {failed && <span className="w-full text-danger-ink" role="alert">{m('failed')}</span>}
    </div>
  )
}

export default defineWebPlugin({
  ui: { settingsPages: [{ id: 'storage', title: '版本快照', Component: Storage }] }
})
