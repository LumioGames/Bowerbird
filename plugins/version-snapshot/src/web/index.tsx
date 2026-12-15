import * as React from 'react'
import { Button, defineMessages, defineWebPlugin, useMessages, useShell } from '@bowerbird/plugin-sdk/web'
import type { CleanupReason, CleanupResult, Usage } from '../shared/cleanup'

const messages = defineMessages({
  'zh-CN': {
    notReady: '快照存储尚未就绪，请稍后重试。',
    indexUnavailable: '资产库扫描尚未完成。请在完整扫描结束后重试。',
    lookupFailed: '查询资产失败，未清理旧版本。请稍后重试。',
    historyUnavailable: '无法读取快照历史，已停止清理。请检查文件是否可访问。',
    unknownAssets: '本机找不到的资产已跳过，其快照全部保留。',
    gracePeriod: '本机移除旧版本后，至少保留一天。届时仍无历史引用的内容才会从磁盘删除。',
    usage: '占用 {size}，共 {count} 份不同的文件内容', refresh: '刷新', clean: '清理旧版本…', confirm: '清理旧版本？',
    warning: '本机可用的每个资产只保留最新的快照。旧快照将无法预览、对比或恢复。资产文件和版本记录都会保留。',
    remove: '清理旧版本', failed: '无法读取或清理快照，请重试。'
  },
  en: {
    notReady: 'Snapshot storage is not ready. Try again later.',
    indexUnavailable: 'The library scan is incomplete. Try again after a full scan finishes.',
    lookupFailed: 'Could not look up assets. No versions were removed. Try again later.',
    historyUnavailable: 'Cleanup stopped because snapshot history could not be read. Check file access.',
    unknownAssets: 'All snapshots were kept for assets unavailable on this device.',
    gracePeriod: 'After this device removes a version, its content stays on disk for at least 24 hours and is deleted only if no history still refers to it.',
    usage: '{size} used by {count} unique files', refresh: 'Refresh', clean: 'Clean up old versions…', confirm: 'Clean up old versions?',
    warning: 'Only the latest snapshot of each locally available asset will remain. Older snapshots can no longer be previewed, compared or restored. Asset files and version records will be kept.',
    remove: 'Clean up old versions', failed: 'Could not read or clean up snapshots. Please try again.'
  },
  ja: {
    notReady: 'スナップショットの保存先がまだ準備できていません。後でもう一度お試しください。',
    indexUnavailable: 'ライブラリのスキャンが完了していません。フルスキャンの完了後にもう一度お試しください。',
    lookupFailed: 'アセットを検索できなかったため、古いバージョンは削除されませんでした。後でもう一度お試しください。',
    historyUnavailable: 'スナップショットの履歴を読み取れないため、削除を中止しました。ファイルへのアクセス権を確認してください。',
    unknownAssets: 'この端末で見つからないアセットのスナップショットはすべて残しました。',
    gracePeriod: 'この端末で古いバージョンを削除してから 24 時間以上経過し、どの履歴からも参照されていない内容だけをディスクから削除します。',
    usage: '使用量 {size}、重複を除くファイル数 {count}', refresh: '更新', clean: '古いバージョンを削除…', confirm: '古いバージョンを削除しますか？',
    warning: 'この端末で利用できる各アセットの最新のスナップショットだけを残します。古いスナップショットはプレビュー、比較、復元できなくなります。アセットファイルとバージョン履歴は残ります。',
    remove: '古いバージョンを削除', failed: 'スナップショットの読み込みまたは削除ができません。もう一度お試しください。'
  },
  ko: {
    notReady: '스냅샷 저장소가 아직 준비되지 않았습니다. 나중에 다시 시도하세요.',
    indexUnavailable: '라이브러리 스캔이 완료되지 않았습니다. 전체 스캔이 끝난 후 다시 시도하세요.',
    lookupFailed: '에셋을 조회할 수 없어 이전 버전을 삭제하지 않았습니다. 나중에 다시 시도하세요.',
    historyUnavailable: '스냅샷 기록을 읽을 수 없어 정리를 중단했습니다. 파일 접근 권한을 확인하세요.',
    unknownAssets: '이 기기에서 찾을 수 없는 에셋의 스냅샷은 모두 보존했습니다.',
    gracePeriod: '이 기기에서 이전 버전을 삭제한 뒤 최소 24시간이 지나고 어떤 기록에서도 참조하지 않는 내용만 디스크에서 삭제합니다.',
    usage: '중복 제외 파일 {count}개에 {size} 사용 중', refresh: '새로 고침', clean: '이전 버전 정리…', confirm: '이전 버전을 정리할까요?',
    warning: '이 기기에서 사용할 수 있는 각 에셋의 최신 스냅샷만 남깁니다. 이전 스냅샷은 미리 보기, 비교 또는 복원할 수 없습니다. 에셋 파일과 버전 기록은 유지됩니다.',
    remove: '이전 버전 정리', failed: '스냅샷을 읽거나 정리할 수 없습니다. 다시 시도하세요.'
  }
})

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
  const [reason, setReason] = React.useState<CleanupReason>()
  const [busy, setBusy] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const library = shell.library.id
  const request = React.useCallback(async (clean: boolean, signal?: AbortSignal) => {
    setBusy(true)
    setFailed(false)
    setReason(undefined)
    try {
      const data = await shell.api.json<CleanupResult>(clean ? 'POST' : 'GET', '/plugins/bowerbird.version-snapshot/' + (clean ? 'cleanup' : 'usage'),
        { query: { library }, ...(clean ? { body: {} } : {}), signal })
      if (!signal?.aborted) {
        if ('bytes' in data) setUsage(data)
        setReason(data.reason)
      }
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
      {reason && <span className="w-full text-ink-2" role="status">{m(reason)}</span>}
      {failed && <span className="w-full text-danger-ink" role="alert">{m('failed')}</span>}
    </div>
  )
}

export default defineWebPlugin({
  ui: { settingsPages: [{ id: 'storage', title: '版本快照', Component: Storage }] }
})
