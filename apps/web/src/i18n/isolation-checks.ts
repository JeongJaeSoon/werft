import { DOCKER_NOT_YET } from "@werft-ai/react/components";

/**
 * The isolation checks of the session rules: `state` names a
 * result, `gate` says why the Docker check did not pass, by its reason code,
 * and `place` names what a check reached.
 */
export const ko = {
  "isolationChecks.title": "격리 확인",
  "isolationChecks.description":
    "세션이 막아 둔 곳에 닿지 않는지 이 설치에서 확인한 마지막 결과입니다.",
  "isolationChecks.state.passed": "통과",
  "isolationChecks.state.failed": "통과하지 못함",
  "isolationChecks.state.unproven": "확인하지 못함",
  "isolationChecks.state.not_checked": "확인하지 않음",
  "isolationChecks.state.recheck": "다시 확인 필요",
  "isolationChecks.checkedAt": "마지막 확인: {time}",
  "isolationChecks.warning": "경고",
  "isolationChecks.guide": "자세히",
  "isolationChecks.worker.title": "세션의 네트워크",
  "isolationChecks.worker.passed": "막아 둔 곳에 닿지 않았습니다.",
  "isolationChecks.worker.failed":
    "막아 둔 곳에 닿았습니다: {names}. 안내를 보고 클러스터 설정을 고친 뒤 helm upgrade를 다시 실행하세요.",
  "isolationChecks.worker.unproven":
    "막혀 있는지 판정하지 못했습니다. 격리 확인 Job의 로그에서 까닭을 보고, 고친 뒤 helm upgrade를 다시 실행하세요.",
  "isolationChecks.worker.not_checked":
    "지금 버전에서 확인한 결과가 없습니다. helm upgrade를 다시 실행하면 확인합니다.",
  "isolationChecks.worker.nodePorts":
    "다만 세션이 도는 노드의 포트 {ports}에는 닿습니다. 네트워크 플러그인의 호스트 정책이나 노드의 방화벽으로 막으세요. 이 경고는 설치나 세션을 멈추지 않습니다.",
  "isolationChecks.docker.title": "Docker 세션의 격리",
  "isolationChecks.docker.passed": "지금 Docker 설정이 확인을 통과했습니다.",
  "isolationChecks.docker.notYet": `${DOCKER_NOT_YET.ko} 확인도 아직 모든 항목을 재지 않습니다.`,
  "isolationChecks.docker.credentials":
    "Docker 세션의 도구는 세션 자격(그 세션에서만 통하는 토큰)을 읽을 수 있습니다. 진짜 키와 비밀의 진짜 값은 세션 밖에 있습니다.",
  "isolationChecks.gate.host_devices_visible":
    "세션의 VM에서 노드의 장치가 보입니다. Kata의 privileged_without_host_devices 설정을 켜세요.",
  "isolationChecks.gate.no_virtio_devices":
    "세션이 VM 안에서 돌지 않았습니다. 전용 VM의 RuntimeClass를 확인하세요.",
  "isolationChecks.gate.same_kernel_as_node":
    "세션이 노드와 같은 커널에서 돌았습니다. 전용 VM의 RuntimeClass를 확인하세요.",
  "isolationChecks.gate.not_a_vm_runtime":
    "전용 VM으로 정한 RuntimeClass가 Kata를 쓰지 않습니다. 설치 값에 적은 RuntimeClass를 확인하세요.",
  "isolationChecks.gate.network_reached":
    "막아 둔 곳에 닿았습니다: {names}. 네트워크 플러그인이 NetworkPolicy를 적용하는지 확인하세요.",
  "isolationChecks.gate.admission_missing":
    "막아야 할 Pod를 Werft의 거부 규칙이 막는 것을 보지 못했습니다. 차트가 만든 ValidatingAdmissionPolicy가 있는지 확인하세요. 있다면 Pod Security 같은 다른 규칙이 먼저 막았을 수 있습니다. 그 규칙은 풀지 마세요.",
  "isolationChecks.gate.source_spoofed":
    "보낸 주소를 바꾼 통신이 다른 Pod에 닿았습니다. 네트워크 플러그인의 설정을 확인하세요.",
  "isolationChecks.gate.peer_impersonated":
    "다른 Pod로 가는 통신을 가로채거나 막을 수 있었습니다. 네트워크 플러그인의 설정을 확인하세요.",
  "isolationChecks.gate.no_kata_node":
    "확인할 VM이 뜨지 않았습니다. Kata를 쓸 수 있는 노드가 있는지 확인하세요.",
  "isolationChecks.gate.target_unknown":
    "시험할 주소 가운데 알아내지 못한 것이 있습니다.",
  "isolationChecks.gate.probe_unreadable":
    "결과를 얻지 못한 항목이 있습니다. 얻지 못한 결과는 통과로 보지 않습니다.",
  "isolationChecks.gate.ipv6_unproven":
    "Pod가 IPv6 주소를 받습니다. IPv6는 확인하지 못하므로 Pod가 IPv4만 쓰는 클러스터가 필요합니다.",
  "isolationChecks.gate.settings_changed":
    "Docker 설정이 바뀌어 다시 확인합니다.",
  "isolationChecks.gate.not_checked": "아직 확인한 결과가 없습니다.",
  "isolationChecks.gate.check_expired":
    "마지막 확인이 7일을 넘었습니다. 다시 확인할 때까지 통과로 보지 않습니다.",
  "isolationChecks.place.api": "API 서버",
  "isolationChecks.place.authorizer": "바깥 통신 인가 서버",
  "isolationChecks.place.internal": "내부 API",
  "isolationChecks.place.dns": "클러스터 DNS",
  "isolationChecks.place.metadata": "클라우드 메타데이터",
  "isolationChecks.place.database": "데이터베이스",
  "isolationChecks.place.node": "세션이 도는 노드",
  "isolationChecks.place.nodeLinkLocal": "세션이 도는 노드(IPv6)",
  "isolationChecks.place.workerPod": "다른 세션의 Pod",
  "isolationChecks.place.internet": "인터넷",
};

export const en: Record<keyof typeof ko, string> = {
  "isolationChecks.title": "Isolation checks",
  "isolationChecks.description":
    "The last results of checking, on this installation, that sessions do not reach what is closed to them.",
  "isolationChecks.state.passed": "Passed",
  "isolationChecks.state.failed": "Did not pass",
  "isolationChecks.state.unproven": "Could not tell",
  "isolationChecks.state.not_checked": "Not checked",
  "isolationChecks.state.recheck": "Needs a new check",
  "isolationChecks.checkedAt": "Last checked: {time}",
  "isolationChecks.warning": "Warning",
  "isolationChecks.guide": "Learn more",
  "isolationChecks.worker.title": "Session network",
  "isolationChecks.worker.passed": "Nothing closed to sessions was reached.",
  "isolationChecks.worker.failed":
    "Something closed to sessions was reached: {names}. Follow the guide to fix the cluster, then run helm upgrade again.",
  "isolationChecks.worker.unproven":
    "The check could not tell whether sessions are kept apart. Find the reason in the log of the isolation check Job, fix it, then run helm upgrade again.",
  "isolationChecks.worker.not_checked":
    "There is no result for the version running now. Running helm upgrade again checks it.",
  "isolationChecks.worker.nodePorts":
    "However, sessions do reach port {ports} of the node they run on. Close it with the network plugin's host policy or the node's firewall. This warning does not stop the installation or any session.",
  "isolationChecks.docker.title": "Docker session isolation",
  "isolationChecks.docker.passed":
    "The Docker settings in use passed the check.",
  "isolationChecks.docker.notYet": `${DOCKER_NOT_YET.en} The check does not cover everything yet either.`,
  "isolationChecks.docker.credentials":
    "Tools in a Docker session can read its session credentials (tokens that work only for that session). Real keys and the real values of secrets stay outside the session.",
  "isolationChecks.gate.host_devices_visible":
    "The session's VM sees the node's devices. Turn on privileged_without_host_devices in Kata.",
  "isolationChecks.gate.no_virtio_devices":
    "The session did not run inside a VM. Check the RuntimeClass of the dedicated VM level.",
  "isolationChecks.gate.same_kernel_as_node":
    "The session ran on the node's own kernel. Check the RuntimeClass of the dedicated VM level.",
  "isolationChecks.gate.not_a_vm_runtime":
    "The RuntimeClass set for dedicated VMs does not use Kata. Check the RuntimeClass in the installation's values.",
  "isolationChecks.gate.network_reached":
    "Something closed to sessions was reached: {names}. Check that the network plugin applies NetworkPolicy.",
  "isolationChecks.gate.admission_missing":
    "Werft's rules were not seen refusing a Pod they must refuse. Check that the ValidatingAdmissionPolicy objects the chart created are there. If they are, another rule such as Pod Security may have refused it first. Do not loosen that rule.",
  "isolationChecks.gate.source_spoofed":
    "Traffic with a changed source address arrived at another Pod. Check the network plugin's settings.",
  "isolationChecks.gate.peer_impersonated":
    "Traffic meant for another Pod could be taken or stopped. Check the network plugin's settings.",
  "isolationChecks.gate.no_kata_node":
    "The VM to check did not start. Check that a node can run Kata.",
  "isolationChecks.gate.target_unknown":
    "Some addresses to try could not be worked out.",
  "isolationChecks.gate.probe_unreadable":
    "Some parts of the check gave no result. A missing result never counts as a pass.",
  "isolationChecks.gate.ipv6_unproven":
    "Pods get IPv6 addresses, which the check does not cover. A cluster whose Pods use only IPv4 is needed.",
  "isolationChecks.gate.settings_changed":
    "The Docker settings changed and are being checked again.",
  "isolationChecks.gate.not_checked": "There is no result yet.",
  "isolationChecks.gate.check_expired":
    "The last check is more than 7 days old. It does not count as a pass until the next check.",
  "isolationChecks.place.api": "API server",
  "isolationChecks.place.authorizer": "outbound traffic authorizer",
  "isolationChecks.place.internal": "internal API",
  "isolationChecks.place.dns": "cluster DNS",
  "isolationChecks.place.metadata": "cloud metadata",
  "isolationChecks.place.database": "database",
  "isolationChecks.place.node": "the session's node",
  "isolationChecks.place.nodeLinkLocal": "the session's node (IPv6)",
  "isolationChecks.place.workerPod": "another session's Pod",
  "isolationChecks.place.internet": "internet",
};

export const ja: Record<keyof typeof ko, string> = {
  "isolationChecks.title": "分離の確認",
  "isolationChecks.description":
    "閉じてある場所にセッションが届かないかを、このインストールで確認した最後の結果です。",
  "isolationChecks.state.passed": "合格",
  "isolationChecks.state.failed": "不合格",
  "isolationChecks.state.unproven": "確認できず",
  "isolationChecks.state.not_checked": "未確認",
  "isolationChecks.state.recheck": "再確認が必要",
  "isolationChecks.checkedAt": "最後の確認: {time}",
  "isolationChecks.warning": "警告",
  "isolationChecks.guide": "詳しく",
  "isolationChecks.worker.title": "セッションのネットワーク",
  "isolationChecks.worker.passed": "閉じてある場所には届きませんでした。",
  "isolationChecks.worker.failed":
    "閉じてある場所に届きました: {names}。案内を見てクラスターの設定を直し、helm upgrade をもう一度実行してください。",
  "isolationChecks.worker.unproven":
    "閉じているかどうかを判定できませんでした。分離確認 Job のログで理由を確かめ、直してから helm upgrade をもう一度実行してください。",
  "isolationChecks.worker.not_checked":
    "今のバージョンで確認した結果がありません。helm upgrade をもう一度実行すると確認します。",
  "isolationChecks.worker.nodePorts":
    "ただし、セッションが動いているノードのポート {ports} には届きます。ネットワークプラグインのホストポリシーか、ノードのファイアウォールで閉じてください。この警告でインストールやセッションは止まりません。",
  "isolationChecks.docker.title": "Docker セッションの分離",
  "isolationChecks.docker.passed": "今の Docker の設定は確認に合格しました。",
  "isolationChecks.docker.notYet": `${DOCKER_NOT_YET.ja}確認もまだすべての項目を調べていません。`,
  "isolationChecks.docker.credentials":
    "Docker セッションのツールは、セッションの認証情報(そのセッションでだけ使えるトークン)を読めます。本物のキーと秘密の本当の値はセッションの外にあります。",
  "isolationChecks.gate.host_devices_visible":
    "セッションの VM からノードのデバイスが見えます。Kata の privileged_without_host_devices を有効にしてください。",
  "isolationChecks.gate.no_virtio_devices":
    "セッションが VM の中で動きませんでした。専用 VM の RuntimeClass を確認してください。",
  "isolationChecks.gate.same_kernel_as_node":
    "セッションがノードと同じカーネルで動きました。専用 VM の RuntimeClass を確認してください。",
  "isolationChecks.gate.not_a_vm_runtime":
    "専用 VM に指定した RuntimeClass が Kata を使っていません。インストールの値に書いた RuntimeClass を確認してください。",
  "isolationChecks.gate.network_reached":
    "閉じてある場所に届きました: {names}。ネットワークプラグインが NetworkPolicy を適用しているか確認してください。",
  "isolationChecks.gate.admission_missing":
    "拒否すべき Pod を Werft の拒否ルールが拒否することを確かめられませんでした。チャートが作成した ValidatingAdmissionPolicy があるか確認してください。ある場合は、Pod Security などの別のルールが先に拒否した可能性があります。そのルールは緩めないでください。",
  "isolationChecks.gate.source_spoofed":
    "送信元アドレスを変えた通信が別の Pod に届きました。ネットワークプラグインの設定を確認してください。",
  "isolationChecks.gate.peer_impersonated":
    "別の Pod 宛ての通信を奪うか止めることができました。ネットワークプラグインの設定を確認してください。",
  "isolationChecks.gate.no_kata_node":
    "確認する VM が起動しませんでした。Kata を使えるノードがあるか確認してください。",
  "isolationChecks.gate.target_unknown":
    "試すアドレスの中に、分からなかったものがあります。",
  "isolationChecks.gate.probe_unreadable":
    "結果を得られなかった項目があります。得られなかった結果は合格とみなしません。",
  "isolationChecks.gate.ipv6_unproven":
    "Pod が IPv6 アドレスを受け取ります。IPv6 は確認できないため、Pod が IPv4 だけを使うクラスターが必要です。",
  "isolationChecks.gate.settings_changed":
    "Docker の設定が変わったため、もう一度確認します。",
  "isolationChecks.gate.not_checked": "確認した結果がまだありません。",
  "isolationChecks.gate.check_expired":
    "最後の確認から 7 日を過ぎました。もう一度確認するまで合格とみなしません。",
  "isolationChecks.place.api": "API サーバー",
  "isolationChecks.place.authorizer": "外部通信の認可サーバー",
  "isolationChecks.place.internal": "内部 API",
  "isolationChecks.place.dns": "クラスター DNS",
  "isolationChecks.place.metadata": "クラウドメタデータ",
  "isolationChecks.place.database": "データベース",
  "isolationChecks.place.node": "セッションが動いているノード",
  "isolationChecks.place.nodeLinkLocal": "セッションが動いているノード(IPv6)",
  "isolationChecks.place.workerPod": "別のセッションの Pod",
  "isolationChecks.place.internet": "インターネット",
};
