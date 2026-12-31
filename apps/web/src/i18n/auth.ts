export const authKo = {
  "login.title": "로그인",
  "login.email": "이메일",
  "login.password": "비밀번호",
  "login.submit": "로그인",
  "login.submitting": "로그인하는 중…",
  "login.wrongCredentials": "이메일 또는 비밀번호가 맞지 않습니다.",
  "login.tooManyAttempts": "시도가 너무 많습니다 — 잠시 뒤 다시 시도하세요.",
  "login.notice.bootstrapDone":
    "이미 첫 오너가 있습니다. 그 계정으로 로그인하세요.",
  "login.notice.loggedOut": "로그아웃했습니다.",
  "login.notice.created":
    "첫 오너를 만들었습니다. 방금 정한 비밀번호로 로그인하세요.",

  "login.or": "또는",
  "login.alternatives": "다른 로그인 방법",
  "login.emergency.open": "비상 로그인",
  "login.emergency.hint":
    "이 설치는 비밀번호 로그인을 꺼 두었습니다. 프라이머리 오너만 비밀번호로 로그인할 수 있습니다.",
  "login.provider.submit": "{name} 계정으로 로그인",
  "login.provider.starting": "로그인 화면으로 이동하는 중…",
  "login.provider.title": "SSO 로그인",
  "login.provider.rejected":
    "이 계정으로 로그인하지 못했습니다 — 초대받은 이메일 주소의 계정인지 확인하고 다시 시도하세요. 이미 Werft를 쓰고 있으면 지금 쓰는 방법으로 로그인해 {menu.account} > {menu.loginMethods}에서 이 계정을 연결하세요.",
  "login.provider.askOwner":
    "이 계정으로 로그인하지 못했습니다 — 워크스페이스 오너에게 물어보세요.",
  "login.provider.elsewhere":
    "로그인을 시작한 주소와 돌아온 주소가 다릅니다 — 이 주소({origin})에서 처음부터 다시 시작하세요.",
  "login.provider.forbidden":
    "이 계정으로는 로그인할 수 없습니다 — 워크스페이스가 허용한 도메인의 계정을 쓰세요.",
  "login.provider.cancelled": "로그인을 마치지 못했습니다 — 다시 시도하세요.",
  "login.provider.backToLogin": "로그인 화면으로",
  "login.provider.unavailable":
    "이 로그인 방법은 지금 쓸 수 없습니다 — 로그인 화면에서 다른 방법을 고르세요.",

  "bootstrap.title": "첫 오너 만들기",
  "bootstrap.intro":
    "이 설치의 첫 오너와 워크스페이스를 만듭니다. 이 설정 링크는 한 번만 쓸 수 있습니다.",
  "bootstrap.email": "오너 이메일",
  "bootstrap.displayName": "이름",
  "bootstrap.password": "비밀번호",
  "bootstrap.passwordHint": "{min}자 이상",
  "bootstrap.workspaceName": "워크스페이스 이름",
  "bootstrap.workspaceSlug": "워크스페이스 식별자 (slug)",
  "bootstrap.workspaceSlugHint":
    "워크스페이스를 서로 구분하는 이름이라 다른 워크스페이스와 겹칠 수 없고, 나중에 바꿀 수 없습니다. 영문 소문자, 숫자, 하이픈(-)",
  "bootstrap.submit": "오너 만들기",
  "bootstrap.submitting": "만드는 중…",
  "bootstrap.loginLink": "이미 오너가 있다면 로그인",
  "bootstrap.ownerExistsLogin": "로그인하기",
  "bootstrap.linkMissing.title": "설정 링크로 열어야 합니다",
  "bootstrap.linkMissing.body":
    "첫 오너는 운영자가 setup-link 명령으로 만든 일회용 설정 링크로만 만들 수 있습니다. 그 링크를 그대로 여세요.",
  "bootstrap.linkInvalid.title": "이 설정 링크는 쓸 수 없습니다",
  "bootstrap.linkInvalid.body":
    "이미 썼거나, {hours}시간이 지났거나, 더 새 링크로 바뀌었습니다. 아직 오너가 없다면 운영자에게 setup-link 명령을 다시 실행해 달라고 하세요.",

  "passwordLink.title": "새 비밀번호 만들기",
  "passwordLink.intro":
    "만들면 모든 기기에서 로그아웃됩니다. 이 링크는 한 번만 쓸 수 있습니다.",
  "passwordLink.closed":
    "로그인은 지금처럼 회사 로그인으로 합니다. 이 비밀번호는 본인 확인에 입력합니다.",
  "passwordLink.closed.emergency":
    "회사 로그인이 안 될 때의 비상 로그인에도 씁니다.",
  "passwordLink.submit": "비밀번호 만들기",
  "passwordLink.done": "새 비밀번호를 만들었습니다. 다시 로그인하세요.",
  "passwordLink.unusable.title": "이 링크는 쓸 수 없습니다",
  "passwordLink.unusable.body":
    "이미 썼거나, 60분이 지났거나, 새 링크로 바뀌었습니다. 링크를 준 사람에게 새 링크를 요청하세요.",

  "invite.title": "초대 수락",
  "invite.intro":
    "초대를 수락하면 워크스페이스에 들어갑니다. 이 이메일로 이미 계정이 있으면 그 비밀번호를, 처음이면 새로 쓸 비밀번호를 넣으세요.",
  "invite.password": "비밀번호",
  "invite.passwordHint": "{min}자 이상. 기존 계정이면 지금 쓰는 비밀번호",
  "invite.displayName": "이름",
  "invite.displayNameHint":
    "처음 가입할 때만 씁니다. 비우면 이메일 앞부분을 씁니다",
  "invite.submit": "초대 수락",
  "invite.submitting": "수락하는 중…",
  "invite.wrongPassword":
    "비밀번호가 맞지 않습니다. 이 이메일로 이미 계정이 있으면 그 계정의 비밀번호를 넣으세요. SSO로만 로그인해 온 계정은 비밀번호가 없어 여기서 수락할 수 없습니다 — 오너에게 다시 활성화해 달라고 요청하세요.",
  "invite.expired.title": "쓸 수 없는 초대입니다",
  "invite.expired.body":
    "만료됐거나 거둔 초대입니다. 초대한 사람에게 새 링크를 요청하세요.",
  "invite.used.title": "이미 수락한 초대입니다",
  "invite.used.body":
    "이 초대는 이미 쓰였습니다. 수락한 계정으로 로그인하세요.",
  "invite.login": "로그인 화면으로",
  "invite.member.title": "이미 이 워크스페이스의 멤버입니다",
  "invite.member.body":
    "{email} 계정으로 {workspace}에 로그인되어 있어 초대를 수락할 필요가 없습니다.",
  "invite.member.home": "워크스페이스로 가기",
  "invite.member.switch": "로그아웃하고 다른 계정으로 수락",
  "invite.steps": "초대 수락 단계",
  "invite.step.account": "계정 확인",
  "invite.step.password": "비밀번호 입력",
  "invite.account.question": "초대받은 이메일로 쓰는 계정이 있습니까?",
  "invite.account.existing": "네, 계정이 있습니다",
  "invite.account.new": "아니요, 처음입니다",
  "invite.provider.alternatives": "비밀번호 없이 가입",
  "invite.provider.hint":
    "처음이면 로그인 공급자의 계정으로 가입할 수도 있습니다. 비밀번호는 정하지 않고, 계정의 이메일은 초대받은 주소가 됩니다.",
  "invite.provider.submit": "{name} 계정으로 가입",
  "invite.closed.title": "로그인 서비스의 계정으로 가입",
  "invite.closed.noProvider":
    "지금 가입에 쓸 수 있는 로그인 공급자가 없습니다 — 잠시 뒤 다시 시도하세요. 계속 안 되면 초대한 사람에게 문의하세요.",
  "invite.closed.intro":
    "초대를 수락하면 워크스페이스에 들어갑니다. 이 설치는 비밀번호 로그인을 꺼 두어, 로그인 공급자의 계정으로 가입합니다. 계정의 이메일은 초대받은 주소가 됩니다.",
  "invite.closed.refused":
    "이 설치는 비밀번호 로그인을 꺼 두어 비밀번호로는 가입할 수 없습니다 — 받은 초대 링크를 다시 열어 로그인 공급자의 계정으로 가입하세요.",
  "invite.provider.refused":
    "가입하지 못했습니다 — 받은 초대 링크를 다시 열어 처음부터 시도하세요. 계속 안 되면 초대를 거뒀거나 초대가 만료됐을 수 있으니 초대한 사람에게 문의하세요. 이미 Werft를 쓰고 있으면 지금 쓰는 방법으로 로그인해 {menu.account} > {menu.loginMethods}에서 이 계정을 연결하세요.",
  "invite.provider.cancelled":
    "가입을 마치지 못했습니다 — 받은 초대 링크를 다시 열어 시도하세요.",
  "invite.provider.elsewhere":
    "가입을 시작한 주소와 돌아온 주소가 다릅니다 — 이 주소({origin})에서 받은 초대 링크를 다시 열어 처음부터 시도하세요.",
  "invite.provider.forbidden":
    "이 계정으로는 가입할 수 없습니다 — 워크스페이스가 허용한 도메인의 계정을 쓰세요.",
  "invite.provider.unavailable":
    "이 로그인 공급자로는 지금 가입할 수 없습니다 — 받은 초대 링크를 다시 열어 다른 방법으로 가입하세요.",
  "invite.passwordTitle.existing": "기존 계정으로 수락",
  "invite.passwordTitle.new": "새 계정으로 수락",
  "invite.back": "이전",
  "invite.invalid.title": "초대 링크가 올바르지 않습니다",
  "invite.invalid.body":
    "링크가 잘렸거나 바뀌었거나, 더 쓰지 않는 옛 링크일 수 있습니다. 받은 링크 전체를 그대로 다시 여세요. 그래도 열리지 않으면 초대한 사람에게 새 초대를 요청하세요.",
};

export const authEn: Record<keyof typeof authKo, string> = {
  "login.title": "Log in",
  "login.email": "Email",
  "login.password": "Password",
  "login.submit": "Log in",
  "login.submitting": "Logging in…",
  "login.wrongCredentials": "The email or password is wrong.",
  "login.tooManyAttempts": "Too many attempts — try again shortly.",
  "login.notice.bootstrapDone":
    "A first owner already exists. Log in with that account.",
  "login.notice.loggedOut": "You are logged out.",
  "login.notice.created":
    "The first owner is ready. Log in with the password you just set.",

  "login.or": "or",
  "login.alternatives": "Other ways to log in",
  "login.emergency.open": "Emergency login",
  "login.emergency.hint":
    "Password login is turned off on this installation. Only the primary owner can log in with a password.",
  "login.provider.submit": "Sign in with {name}",
  "login.provider.starting": "Going to the sign-in page…",
  "login.provider.title": "SSO login",
  "login.provider.rejected":
    "Could not log in with this account — make sure it uses the email address you were invited with, then try again. If you already use Werft, log in the way you do now and connect this account in {menu.account} > {menu.loginMethods}.",
  "login.provider.askOwner":
    "Could not log in with this account — ask an owner of the workspace.",
  "login.provider.elsewhere":
    "The login started at a different address than the one it came back to — start over at this address ({origin}).",
  "login.provider.forbidden":
    "This account cannot log in here — use an account from a domain this workspace allows.",
  "login.provider.cancelled": "The login was not completed — try again.",
  "login.provider.backToLogin": "Back to log in",
  "login.provider.unavailable":
    "This way to log in is not available right now — pick another one on the login page.",

  "bootstrap.title": "Create the first owner",
  "bootstrap.intro":
    "Create the first owner and the workspace of this installation. This setup link works once.",
  "bootstrap.email": "Owner email",
  "bootstrap.displayName": "Name",
  "bootstrap.password": "Password",
  "bootstrap.passwordHint": "At least {min} characters",
  "bootstrap.workspaceName": "Workspace name",
  "bootstrap.workspaceSlug": "Workspace identifier (slug)",
  "bootstrap.workspaceSlugHint":
    "Tells workspaces apart, so no other workspace can use it, and it cannot be changed later. Lowercase letters, digits and hyphens (-)",
  "bootstrap.submit": "Create owner",
  "bootstrap.submitting": "Creating…",
  "bootstrap.loginLink": "Already have an owner? Log in",
  "bootstrap.ownerExistsLogin": "Log in",
  "bootstrap.linkMissing.title": "Open this page from a setup link",
  "bootstrap.linkMissing.body":
    "The first owner can only be created from the one-time setup link an operator makes with the setup-link command. Open that link as it is.",
  "bootstrap.linkInvalid.title": "This setup link can't be used",
  "bootstrap.linkInvalid.body":
    "It was already used, is more than {hours} hours old, or a newer link replaced it. If there is no owner yet, ask an operator to run the setup-link command again.",

  "passwordLink.title": "Create a new password",
  "passwordLink.intro":
    "Creating it logs you out on every device. This link works once.",
  "passwordLink.closed":
    "Keep signing in through your company as you do now. You enter this password to confirm it is you.",
  "passwordLink.closed.emergency":
    "You also use it for the emergency login when company login does not work.",
  "passwordLink.submit": "Create password",
  "passwordLink.done": "Your new password is ready. Log in again.",
  "passwordLink.unusable.title": "This link can't be used",
  "passwordLink.unusable.body":
    "It was already used, is more than 60 minutes old, or was replaced by a newer one. Ask the person who gave you the link for a new one.",

  "invite.title": "Accept invite",
  "invite.intro":
    "Accepting adds you to the workspace. If this email already has an account, enter its password; otherwise choose a new one.",
  "invite.password": "Password",
  "invite.passwordHint":
    "At least {min} characters. Your current password if you already have an account",
  "invite.displayName": "Name",
  "invite.displayNameHint":
    "Only used for a new account. If left empty, the part of the email before @ is used",
  "invite.submit": "Accept invite",
  "invite.submitting": "Accepting…",
  "invite.wrongPassword":
    "The password does not match. If this email already has an account, enter that account's password. An account that only signs in with SSO has no password and cannot accept here — ask an owner to re-enable it.",
  "invite.expired.title": "This invite cannot be used",
  "invite.expired.body":
    "It expired or was revoked. Ask whoever invited you for a new link.",
  "invite.used.title": "This invite was already accepted",
  "invite.used.body":
    "It has already been used. Log in with the account that accepted it.",
  "invite.login": "Log in",
  "invite.member.title": "You are already a member of this workspace",
  "invite.member.body":
    "You are logged in to {workspace} as {email}, so there is nothing to accept.",
  "invite.member.home": "Go to the workspace",
  "invite.member.switch": "Log out and accept with another account",
  "invite.steps": "Invite steps",
  "invite.step.account": "Account",
  "invite.step.password": "Password",
  "invite.account.question":
    "Do you already have an account with the invited email?",
  "invite.account.existing": "Yes, I have an account",
  "invite.passwordTitle.existing": "Accept with your account",
  "invite.passwordTitle.new": "Accept with a new account",
  "invite.account.new": "No, I am new here",
  "invite.provider.alternatives": "Join without a password",
  "invite.provider.hint":
    "If you are new, you can also join with a sign-in provider's account. No password is set, and the account's email is the invited address.",
  "invite.provider.submit": "Join with {name}",
  "invite.closed.title": "Join with a sign-in service account",
  "invite.closed.noProvider":
    "No sign-in provider is available to join with right now — try again in a moment. If it keeps happening, ask the person who invited you.",
  "invite.closed.intro":
    "Accepting adds you to the workspace. Password login is turned off on this installation, so you join with a sign-in provider's account. The account's email is the invited address.",
  "invite.closed.refused":
    "Password login is turned off on this installation, so you can't join with a password — open the invite link again and join with a sign-in provider's account.",
  "invite.provider.refused":
    "Could not join — open your invite link again and start over. If it keeps failing, the invite may have been revoked or expired, so ask whoever invited you. If you already use Werft, log in the way you do now and connect this account in {menu.account} > {menu.loginMethods}.",
  "invite.provider.cancelled":
    "Joining was not completed — open your invite link again to retry.",
  "invite.provider.elsewhere":
    "Joining started at a different address than the one it came back to — open your invite link again at this address ({origin}) and start over.",
  "invite.provider.forbidden":
    "This account cannot join here — use an account from a domain this workspace allows.",
  "invite.provider.unavailable":
    "You can't join with this sign-in provider right now — open your invite link again and join another way.",
  "invite.back": "Back",
  "invite.invalid.title": "This invite link is not valid",
  "invite.invalid.body":
    "It may be cut short, changed, or an old link that is no longer used. Open the full link you received again. If it still does not open, ask whoever invited you for a new invite.",
};

export const authJa: Record<keyof typeof authKo, string> = {
  "login.title": "ログイン",
  "login.email": "メールアドレス",
  "login.password": "パスワード",
  "login.submit": "ログイン",
  "login.submitting": "ログイン中…",
  "login.wrongCredentials":
    "メールアドレスまたはパスワードが正しくありません。",
  "login.tooManyAttempts":
    "試行回数が多すぎます。しばらくしてからもう一度お試しください。",
  "login.notice.bootstrapDone":
    "オーナーはすでに存在します。そのアカウントでログインしてください。",
  "login.notice.loggedOut": "ログアウトしました。",
  "login.notice.created":
    "オーナーを作成しました。設定したパスワードでログインしてください。",

  "login.or": "または",
  "login.alternatives": "その他のログイン方法",
  "login.emergency.open": "緊急ログイン",
  "login.emergency.hint":
    "このインストールではパスワードログインがオフになっています。パスワードでログインできるのはプライマリーオーナーだけです。",
  "login.provider.submit": "{name} でログイン",
  "login.provider.starting": "ログインページに移動しています…",
  "login.provider.title": "SSO ログイン",
  "login.provider.rejected":
    "このアカウントでログインできませんでした。招待されたメールアドレスのアカウントか確認して、もう一度お試しください。すでに Werft をお使いの場合は、今お使いの方法でログインし、{menu.account} > {menu.loginMethods}でこのアカウントを連携してください。",
  "login.provider.askOwner":
    "このアカウントでログインできませんでした。ワークスペースのオーナーにお問い合わせください。",
  "login.provider.elsewhere":
    "ログインを始めたアドレスと戻ってきたアドレスが異なります。このアドレス（{origin}）で最初からやり直してください。",
  "login.provider.forbidden":
    "このアカウントではログインできません。ワークスペースで許可されたドメインのアカウントを使ってください。",
  "login.provider.cancelled":
    "ログインが完了しませんでした。もう一度お試しください。",
  "login.provider.backToLogin": "ログイン画面へ",
  "login.provider.unavailable":
    "このログイン方法は現在利用できません。ログイン画面で別の方法を選んでください。",

  "bootstrap.title": "最初のオーナーを作成",
  "bootstrap.intro":
    "このインストールの最初のオーナーとワークスペースを作成します。この設定リンクは一度だけ使えます。",
  "bootstrap.email": "オーナーのメールアドレス",
  "bootstrap.displayName": "名前",
  "bootstrap.password": "パスワード",
  "bootstrap.passwordHint": "{min}文字以上",
  "bootstrap.workspaceName": "ワークスペース名",
  "bootstrap.workspaceSlug": "ワークスペース識別子（slug）",
  "bootstrap.workspaceSlugHint":
    "ワークスペースを区別する名前のため、ほかのワークスペースと重複できず、あとから変更できません。英小文字・数字・ハイフン（-）",
  "bootstrap.submit": "オーナーを作成",
  "bootstrap.submitting": "作成中…",
  "bootstrap.loginLink": "オーナーがすでにいる場合はログイン",
  "bootstrap.ownerExistsLogin": "ログイン",
  "bootstrap.linkMissing.title": "設定リンクから開いてください",
  "bootstrap.linkMissing.body":
    "最初のオーナーは、運用者が setup-link コマンドで作る一回限りの設定リンクからのみ作成できます。そのリンクをそのまま開いてください。",
  "bootstrap.linkInvalid.title": "この設定リンクは使えません",
  "bootstrap.linkInvalid.body":
    "すでに使われたか、{hours}時間が過ぎたか、新しいリンクに置き換えられました。まだオーナーがいない場合は、運用者に setup-link コマンドをもう一度実行してもらってください。",

  "passwordLink.title": "新しいパスワードの作成",
  "passwordLink.intro":
    "作成すると、すべての端末からログアウトされます。このリンクは 1回だけ使えます。",
  "passwordLink.closed":
    "ログインはこれまでどおり会社のログインで行います。このパスワードは本人確認で入力します。",
  "passwordLink.closed.emergency":
    "会社のログインが使えないときの緊急ログインにも使います。",
  "passwordLink.submit": "パスワードを作成",
  "passwordLink.done":
    "新しいパスワードを作成しました。もう一度ログインしてください。",
  "passwordLink.unusable.title": "このリンクは使えません",
  "passwordLink.unusable.body":
    "すでに使われたか、60分が過ぎたか、新しいリンクに置き換えられました。リンクを渡した人に、新しいリンクを依頼してください。",

  "invite.title": "招待を承諾",
  "invite.intro":
    "招待を承諾すると、ワークスペースに参加します。このメールアドレスのアカウントがすでにある場合はそのパスワードを、初めての場合は新しいパスワードを入力してください。",
  "invite.password": "パスワード",
  "invite.passwordHint":
    "{min}文字以上。既存のアカウントの場合は現在のパスワード",
  "invite.displayName": "名前",
  "invite.displayNameHint":
    "新規登録時のみ使います。空欄の場合はメールアドレスの @ より前の部分を使います",
  "invite.submit": "招待を承諾",
  "invite.submitting": "承諾中…",
  "invite.wrongPassword":
    "パスワードが一致しません。このメールアドレスのアカウントがすでにある場合は、そのアカウントのパスワードを入力してください。SSO ログインのみで利用してきたアカウントにはパスワードがないため、ここでは承諾できません。オーナーに再有効化を依頼してください。",
  "invite.expired.title": "この招待は使用できません",
  "invite.expired.body":
    "期限切れか、取り消された招待です。招待した人に新しいリンクを依頼してください。",
  "invite.used.title": "この招待は承諾済みです",
  "invite.used.body":
    "この招待はすでに使用されています。承諾したアカウントでログインしてください。",
  "invite.login": "ログイン画面へ",
  "invite.member.title": "すでにこのワークスペースのメンバーです",
  "invite.member.body":
    "{email} で {workspace} にログインしているため、招待を承諾する必要はありません。",
  "invite.member.home": "ワークスペースへ移動",
  "invite.member.switch": "ログアウトして別のアカウントで承諾",
  "invite.steps": "招待承諾のステップ",
  "invite.step.account": "アカウント確認",
  "invite.step.password": "パスワード",
  "invite.account.question":
    "招待されたメールアドレスのアカウントをお持ちですか？",
  "invite.account.existing": "はい、アカウントがあります",
  "invite.account.new": "いいえ、初めてです",
  "invite.provider.alternatives": "パスワードなしで参加",
  "invite.provider.hint":
    "初めての場合は、ログインプロバイダーのアカウントで参加することもできます。パスワードは設定せず、アカウントのメールアドレスは招待されたアドレスになります。",
  "invite.provider.submit": "{name} で参加",
  "invite.closed.title": "ログインサービスのアカウントで参加",
  "invite.closed.noProvider":
    "現在、参加に使えるログインプロバイダーがありません — しばらくしてからもう一度お試しください。続く場合は、招待した人にお問い合わせください。",
  "invite.closed.intro":
    "招待を承諾すると、ワークスペースに参加します。このインストールではパスワードログインがオフになっているため、ログインプロバイダーのアカウントで参加します。アカウントのメールアドレスは招待されたアドレスになります。",
  "invite.closed.refused":
    "このインストールではパスワードログインがオフになっているため、パスワードでは参加できません — 招待リンクをもう一度開き、ログインプロバイダーのアカウントで参加してください。",
  "invite.provider.refused":
    "参加できませんでした。受け取った招待リンクをもう一度開いて、最初からお試しください。解決しない場合は、招待が取り消されたか期限切れの可能性があるため、招待した人にお問い合わせください。すでに Werft をお使いの場合は、今お使いの方法でログインし、{menu.account} > {menu.loginMethods}でこのアカウントを連携してください。",
  "invite.provider.cancelled":
    "参加が完了しませんでした。受け取った招待リンクをもう一度開いてお試しください。",
  "invite.provider.elsewhere":
    "参加を始めたアドレスと戻ってきたアドレスが異なります。このアドレス（{origin}）で受け取った招待リンクをもう一度開き、最初からやり直してください。",
  "invite.provider.forbidden":
    "このアカウントでは参加できません。ワークスペースで許可されたドメインのアカウントを使ってください。",
  "invite.provider.unavailable":
    "このログインプロバイダーでは現在参加できません。受け取った招待リンクをもう一度開き、別の方法で参加してください。",
  "invite.passwordTitle.existing": "既存のアカウントで承諾",
  "invite.passwordTitle.new": "新しいアカウントで承諾",
  "invite.back": "戻る",
  "invite.invalid.title": "招待リンクが正しくありません",
  "invite.invalid.body":
    "リンクが途中で切れているか、変更されているか、もう使われていない古いリンクの可能性があります。受け取ったリンク全体をもう一度開いてください。それでも開けない場合は、招待した人に新しい招待を依頼してください。",
};
