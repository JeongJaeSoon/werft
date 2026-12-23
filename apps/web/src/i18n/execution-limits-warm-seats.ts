/** The execution settings row for how many workers are kept started ahead. */
export const ko = {
  "limits.warmSeats.title": "데운 자리",
  "limits.warmSeats.hint":
    "새로 온 사람이 바로 시작하도록 미리 띄워 두는 작업자 수입니다. 실행 자리 수와 따로 세고, 쓰지 않는 동안에도 서버의 CPU와 메모리를 차지합니다. 데운 자리에서 시작한 세션이 첫 저장 전에 갑자기 멈추면 그때까지의 파일이 없어집니다. Kubernetes 설치에서만 씁니다.",
  "limits.warmSeats.detail":
    "처음 시작하는 세션과 저장본이 있는 세션이 받습니다. Docker를 쓰는 세션은 전처럼 새 작업자로 시작합니다. 0이면 미리 띄우지 않습니다.",
  "limits.warmSeats.label": "데운 자리 수",
  "limits.warmSeats.unit": "개",
  "limits.warmSeats.value": "{value}개",
  "limits.warmSeats.refused": "작업자를 미리 띄우지 않습니다.",
  "limits.warmSeats.applies":
    "저장하면 10초 안에 다음 실행 차례부터 적용됩니다. 수를 줄이면 아직 세션을 받지 않은 작업자부터 내립니다.",
  "limits.warmSeats.invalid": "0부터 {max}까지의 정수를 적으세요.",
  "limits.warmSeats.saved": "데운 자리 수를 저장했습니다.",
};

export const en: Record<keyof typeof ko, string> = {
  "limits.warmSeats.title": "Warm seats",
  "limits.warmSeats.hint":
    "How many workers are kept started ahead, so that someone new starts at once. They are counted apart from the execution slots, and take the server's CPU and memory even while unused. If a session that started in a warm seat stops suddenly before its first save, its files up to then are lost. Only Kubernetes installations use it.",
  "limits.warmSeats.detail":
    "A session starting for the first time, or one with a saved copy, takes one. A session that uses Docker starts in a new worker as before. At 0 none is started ahead.",
  "limits.warmSeats.label": "Number of warm seats",
  "limits.warmSeats.unit": "seats",
  "limits.warmSeats.value": "{value}",
  "limits.warmSeats.refused": "no worker is started ahead.",
  "limits.warmSeats.applies":
    "A save applies within 10 seconds, from the next time a slot is given out. Lowering it stops workers that have no session yet.",
  "limits.warmSeats.invalid": "Enter a whole number from 0 to {max}.",
  "limits.warmSeats.saved": "Saved the number of warm seats.",
};

export const ja: Record<keyof typeof ko, string> = {
  "limits.warmSeats.title": "ウォームシート",
  "limits.warmSeats.hint":
    "新しく来た人がすぐに始められるように、先に起動しておく worker の数です。実行枠とは別に数え、使っていない間もサーバーの CPU とメモリを使います。ウォームシートで始まったセッションが最初の保存の前に突然止まると、それまでのファイルは失われます。Kubernetes のインストールでだけ使います。",
  "limits.warmSeats.detail":
    "初めて始まるセッションと、保存したものがあるセッションが受け取ります。Docker を使うセッションは、これまでどおり新しい worker で始まります。0 なら先に起動しません。",
  "limits.warmSeats.label": "ウォームシートの数",
  "limits.warmSeats.unit": "個",
  "limits.warmSeats.value": "{value} 個",
  "limits.warmSeats.refused": "worker を先に起動しません。",
  "limits.warmSeats.applies":
    "保存すると 10 秒以内に、次に枠を割り当てるときから適用されます。数を減らすと、まだセッションを受け取っていない worker から止めます。",
  "limits.warmSeats.invalid": "0 から {max} までの整数を入力してください。",
  "limits.warmSeats.saved": "ウォームシートの数を保存しました。",
};
