/**
 * The words of the sandbox frame and its worker (sandbox/), merged into the plugin's dictionary by ../i18n.ts.
 * Chinese is the source; English must have every key, with the same placeholders (../__tests__/i18n.test.ts checks).
 * These are the sentences of the errors the sandbox itself gives (`ModelError.message`); the kernel words its own.
 */
export const ZH = {
  'sandbox.unsafe': '沙箱的断网没有生效（{reason}），为了安全没有运行模型源。这张页面的内容安全策略没起作用：可能是浏览器扩展或代理改了响应头，也可能是控制浏览器的程序关掉了策略。',
  'sandbox.noCheck': '这个环境没有 XMLHttpRequest 或 importScripts，检查不了',
  'sandbox.unblocked': '{apis} 没被拦住',
  'sandbox.notLoaded': '已启用建模插件，但沙箱页面没有加载出来。请检查浏览器扩展或网络策略是否拦截了该页面，然后重试。',
  'sandbox.noWorker': '取不到沙箱 Worker 的代码（{detail}）：建模插件的安装可能不完整，重新安装后再运行一次。',
  'sandbox.timeout': '运行超时：{seconds} 秒内没有做完，已经停下。源里可能有死循环或太重的运算；确实要更久的话，在建模插件的设置里调大运行时限。',
  'sandbox.worker': '沙箱的 Worker 出错停下了（{detail}）：可能是内存不够，把源改轻一些再运行。',
  'sandbox.badResult': '沙箱回来的结果不完整，已经丢下：再运行一次；还是这样，就是建模插件出了问题。',
  'sandbox.restarted': '沙箱停止响应，已经重开：再运行一次。',
  'sandbox.cancelled': '这次运行已取消。',
  'sandbox.missingFiles': '取不到源里引用的这些文件，没有运行：{paths}。把它们放回资产库，或者改掉源里引用它们的地方。'
}

export const EN: Record<keyof typeof ZH, string> = {
  'sandbox.unsafe': 'The sandbox could not block network access ({reason}). For safety, the model source did not run. The content security policy for this page was ineffective. A browser extension or proxy may have changed the response headers, or the program controlling the browser may have disabled the policy.',
  'sandbox.noCheck': 'The check requires XMLHttpRequest and importScripts, but at least one is unavailable',
  'sandbox.unblocked': 'Access was allowed through {apis}',
  'sandbox.notLoaded': 'The sandbox page did not load. Check whether a browser extension or network policy blocked it, then try again.',
  'sandbox.noWorker': 'Could not read the sandbox worker ({detail}): the modeling plugin may be installed incompletely; reinstall it, then run again.',
  'sandbox.timeout': 'Run timed out: not done within {seconds} s, so it was stopped. The source may loop forever or do too much; if it really needs longer, raise the run time limit in the modeling plugin\'s settings.',
  'sandbox.worker': 'The sandbox worker failed ({detail}): it may have run out of memory; make the source lighter, then run again.',
  'sandbox.badResult': 'What came back from the sandbox was incomplete and was dropped: run again; if it happens again, the modeling plugin has a problem.',
  'sandbox.restarted': 'The sandbox stopped answering and was restarted: run again.',
  'sandbox.cancelled': 'This run was cancelled.',
  'sandbox.missingFiles': 'Could not read these files the source refers to, so nothing was run: {paths}. Put them back in the library, or change where the source refers to them.'
}

export const JA: Record<keyof typeof ZH, string> = {
  'sandbox.unsafe': 'サンドボックスでネットワークを遮断できなかったため（{reason}）、安全のためモデルのソースを実行しませんでした。このページのコンテンツセキュリティポリシーが機能していません。ブラウザの拡張機能やプロキシが応答ヘッダーを変更したか、ブラウザを制御するプログラムがポリシーを無効にした可能性があります。',
  'sandbox.noCheck': 'この環境には XMLHttpRequest または importScripts がないため確認できません',
  'sandbox.unblocked': '{apis} がブロックされませんでした',
  'sandbox.notLoaded': 'モデリングプラグインは有効ですが、サンドボックスのページを読み込めませんでした。ブラウザの拡張機能やネットワークポリシーでブロックされていないか確認し、再試行してください。',
  'sandbox.noWorker': 'サンドボックスの Worker のコードを取得できません（{detail}）。モデリングプラグインのインストールが不完全な可能性があります。再インストールしてからもう一度実行してください。',
  'sandbox.timeout': '実行がタイムアウトしました。{seconds} 秒以内に完了しなかったため停止しました。ソースに無限ループや重い処理がないか確認してください。時間が必要な場合はモデリングプラグインの設定で実行時間の上限を延ばしてください。',
  'sandbox.worker': 'サンドボックスの Worker がエラーで停止しました（{detail}）。メモリ不足の可能性があります。ソースの処理を軽くして再実行してください。',
  'sandbox.badResult': 'サンドボックスの結果が不完全なため破棄しました。もう一度実行してください。繰り返し発生する場合はモデリングプラグインに問題があります。',
  'sandbox.restarted': 'サンドボックスが応答しなくなったため再起動しました。もう一度実行してください。',
  'sandbox.cancelled': '今回の実行はキャンセルされました。',
  'sandbox.missingFiles': 'ソースが参照するファイルを取得できないため実行しませんでした。対象は {paths} です。ライブラリに戻すか、ソースの参照を変更してください。'
}

export const KO: Record<keyof typeof ZH, string> = {
  'sandbox.unsafe': '샌드박스에서 네트워크를 차단하지 못해({reason}) 안전을 위해 모델 소스를 실행하지 않았어요. 이 페이지의 콘텐츠 보안 정책이 작동하지 않았어요. 브라우저 확장 프로그램이나 프록시가 응답 헤더를 변경했거나 브라우저를 제어하는 프로그램이 정책을 껐을 수 있어요.',
  'sandbox.noCheck': '이 환경에는 XMLHttpRequest 또는 importScripts가 없어 확인할 수 없어요',
  'sandbox.unblocked': '{apis} 차단에 실패했어요',
  'sandbox.notLoaded': '모델링 플러그인은 활성화되어 있지만 샌드박스 페이지를 불러오지 못했어요. 브라우저 확장 프로그램이나 네트워크 정책에서 페이지를 차단했는지 확인한 후 다시 시도하세요.',
  'sandbox.noWorker': '샌드박스 Worker 코드를 가져올 수 없어요({detail}). 모델링 플러그인이 제대로 설치되지 않았을 수 있어요. 다시 설치한 후 실행하세요.',
  'sandbox.timeout': '실행 시간이 초과됐어요. {seconds}초 안에 완료되지 않아 중지했어요. 소스에 무한 루프나 과도한 연산이 있는지 확인하세요. 시간이 더 필요하면 모델링 플러그인 설정에서 실행 제한 시간을 늘리세요.',
  'sandbox.worker': '샌드박스 Worker가 오류로 중지됐어요({detail}). 메모리가 부족할 수 있어요. 소스의 처리량을 줄이고 다시 실행하세요.',
  'sandbox.badResult': '샌드박스에서 받은 결과가 불완전해 폐기했어요. 다시 실행하세요. 같은 현상이 반복되면 모델링 플러그인에 문제가 있어요.',
  'sandbox.restarted': '샌드박스가 응답하지 않아 다시 시작했어요. 다시 실행하세요.',
  'sandbox.cancelled': '이번 실행이 취소됐어요.',
  'sandbox.missingFiles': '소스에서 참조하는 다음 파일을 가져올 수 없어 실행하지 않았어요. {paths}. 파일을 라이브러리에 복원하거나 소스의 참조를 변경하세요.'
}

export const sandboxMessages = { 'zh-CN': ZH, en: EN, ja: JA, ko: KO }
