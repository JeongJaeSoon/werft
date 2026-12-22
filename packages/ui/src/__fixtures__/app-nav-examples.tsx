import {
  ArrowLeft,
  BookOpen,
  Bot,
  Briefcase,
  FileText,
  Gauge,
  Globe,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Link,
  List,
  Lock,
  type LucideIcon,
  Monitor,
  Plug,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  SquarePen,
  Trash2,
  Trophy,
  User,
  Users,
} from "lucide-react";
import type { JSX, ReactNode, Ref } from "react";

import {
  AppNav,
  AppNavFoot,
  AppNavGroup,
  AppNavHead,
  AppNavItem,
  AppNavKey,
  AppNavList,
  AppNavMore,
  AppNavSwitch,
  AppNavSwitchItem,
  AppNavTitle,
  useAppNavRows,
} from "../patterns/app-nav.tsx";
import { Avatar } from "../primitives/avatar.tsx";
import { StatusDot, type StatusDotStatus } from "../primitives/status-dot.tsx";

/*
 * The sidebar in the five shapes the console draws it in, with the rows of
 * the design prototype in its order, so each row's place can be measured
 * against it: the admin side and the work side, each open and folded, and
 * the settings list. Each stands in a box as tall as the window it was
 * measured in.
 */

function noop(): void {}

type Side = "work" | "admin";

const ADMIN_ROWS: readonly (readonly [string, LucideIcon])[] = [
  ["현황", LayoutDashboard],
  ["에이전트 관리", Bot],
  ["세션 관리", List],
  ["사용량", Gauge],
  ["성과", Trophy],
  ["구성원·팀", Users],
  ["워크스페이스 설정", Settings],
];

const AGENT_ROWS: readonly (readonly [string, string, StatusDotStatus])[] = [
  ["배포 지기", "배지", "wait"],
  ["문서 지기", "문지", "run"],
  ["문의 분류", "문분", "idle"],
  ["리뷰 도우미", "리도", "idle"],
  // Drawn only when the list is longer than four.
  ["보안 점검", "보점", "idle"],
  ["데이터 정리", "데정", "idle"],
];

const SESSION_ROWS: readonly (readonly [string, string, StatusDotStatus])[] = [
  ["결제 웹훅 재시도 고치기", "배지", "wait"],
  ["12월 릴리스 노트 초안", "문지", "wait"],
  ["주문 테이블에 환불 사유 칸 추가", "배지", "run"],
  ["온보딩 문서 정리", "문지", "run"],
  ["주간 문의 요약", "문분", "done"],
  ["야간 빌드 실패 원인", "리도", "failed"],
];

const SETTINGS_GROUPS: readonly (readonly [
  string,
  readonly (readonly [string, LucideIcon])[],
])[] = [
  [
    "워크스페이스",
    [
      ["일반", Settings],
      ["성과 규칙", Trophy],
      ["로그인", Lock],
      ["실행 설정", Server],
      ["조직 관리 키", KeyRound],
      ["관리자 지정 필요", User],
      ["오래된 세션 정리", Trash2],
      ["감사 기록", FileText],
    ],
  ],
  [
    "연결·도구",
    [
      ["앱 연동", Plug],
      ["모델 프로바이더", Bot],
      ["MCP 서버", Server],
      ["외부 접속 주소", Globe],
      ["스킬 라이브러리", BookOpen],
    ],
  ],
  [
    "개인 설정",
    [
      ["언어·테마", Globe],
      ["연동 계정", Link],
      ["로그인 세션", Monitor],
      ["API 키", KeyRound],
    ],
  ],
];

// Stands in for what the caller puts at a heading's right end; the link to
// a whole list is not this part's.
function AllLink({
  href,
  children,
}: {
  readonly href: string;
  readonly children: string;
}): JSX.Element {
  return (
    <a href={href} className="font-normal text-subtle-foreground no-underline">
      {children}
    </a>
  );
}

// An agent's tile; a person's avatar is round.
function tile(initials: string): JSX.Element {
  return (
    <Avatar
      shape="square"
      tone={1}
      initials={initials}
      className="rounded-[var(--werft-radius-sm)]"
    />
  );
}

const STATUS_NAME: Record<StatusDotStatus, string> = {
  wait: "답변 대기",
  run: "작업 중",
  idle: "쉬는 중",
  done: "완료",
  failed: "실패",
};

// The dot is colour only, so its name goes beside it for screen readers.
function status(value: StatusDotStatus): JSX.Element {
  return (
    <>
      <StatusDot status={value} />
      <span className="sr-only">, {STATUS_NAME[value]}</span>
    </>
  );
}

function Shell({
  side,
  collapsed,
  foot,
  listRef,
  children,
}: {
  readonly side: Side;
  readonly collapsed: boolean;
  readonly foot?: ReactNode;
  readonly listRef?: Ref<HTMLElement>;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <div className="h-[900px]">
      <AppNav collapsed={collapsed} onCollapsedChange={noop}>
        <AppNavHead
          mark="한"
          name="한빛랩 · Werft"
          collapseLabel="사이드바 접기"
          expandLabel="사이드바 펼치기"
        />
        <AppNavSwitch aria-label="쪽" value={side} onValueChange={noop}>
          <AppNavSwitchItem
            value="work"
            icon={<Briefcase aria-hidden="true" />}
          >
            업무
          </AppNavSwitchItem>
          <AppNavSwitchItem
            value="admin"
            icon={<SlidersHorizontal aria-hidden="true" />}
          >
            관리
          </AppNavSwitchItem>
        </AppNavSwitch>
        <AppNavItem
          variant="search"
          icon={<Search aria-hidden="true" />}
          end={<AppNavKey>⌘K</AppNavKey>}
          aria-keyshortcuts="Meta+K"
        >
          검색
        </AppNavItem>
        <AppNavList aria-label="주 메뉴" ref={listRef}>
          {children}
        </AppNavList>
        <AppNavFoot>
          {foot}
          <AppNavItem
            icon={<Avatar tone={2} initials="서윤" />}
            end={<span className="text-subtle-foreground">어드민</span>}
            asChild={true}
          >
            <a href="/settings/preferences">정서윤</a>
          </AppNavItem>
        </AppNavFoot>
      </AppNav>
    </div>
  );
}

function AdminNav({ collapsed }: { readonly collapsed: boolean }): JSX.Element {
  return (
    <Shell side="admin" collapsed={collapsed}>
      {ADMIN_ROWS.map(([label, Icon], index) => (
        <AppNavItem
          key={label}
          icon={<Icon aria-hidden="true" />}
          current={index === 0}
          asChild={true}
        >
          <a href={`/admin/${index}`}>{label}</a>
        </AppNavItem>
      ))}
    </Shell>
  );
}

function WorkNav({
  collapsed,
  agents = 4,
  sessions = 8,
}: {
  readonly collapsed: boolean;
  /** The lists' totals, past the rows shown. */
  readonly agents?: number;
  readonly sessions?: number;
}): JSX.Element {
  const { ref, shown } = useAppNavRows([agents, sessions]);
  return (
    <Shell side="work" collapsed={collapsed} listRef={ref}>
      <AppNavItem variant="filled" icon={<SquarePen aria-hidden="true" />}>
        새 대화
      </AppNavItem>
      <AppNavItem
        icon={<Inbox aria-hidden="true" />}
        count={5}
        countLabel="답변 대기 5건"
        countTone="attention"
        current={true}
        asChild={true}
      >
        <a href="/inbox">수신함</a>
      </AppNavItem>
      <AppNavGroup
        label="에이전트"
        only="open"
        action={<AllLink href="/roster">{`전체 ${agents}`}</AllLink>}
      >
        <AppNavItem
          only="collapsed"
          icon={<Bot aria-hidden="true" />}
          count={agents}
          asChild={true}
        >
          <a href="/roster">에이전트 모두 보기</a>
        </AppNavItem>
        {AGENT_ROWS.slice(0, Math.min(agents, shown)).map(
          ([name, initials, state], index) => (
            <AppNavItem
              key={name}
              only="open"
              icon={tile(initials)}
              end={status(state)}
              asChild={true}
            >
              <a href={`/chat/${index}`}>{name}</a>
            </AppNavItem>
          ),
        )}
        <AppNavMore total={agents} shown={shown}>
          {(more) => <a href="/roster">{`${more}개 더 보기`}</a>}
        </AppNavMore>
      </AppNavGroup>
      <AppNavGroup
        label="세션"
        only="open"
        action={<AllLink href="/tasks">{`전체 ${sessions}`}</AllLink>}
      >
        <AppNavItem
          only="collapsed"
          icon={<List aria-hidden="true" />}
          count={sessions}
          asChild={true}
        >
          <a href="/tasks">세션 모두 보기</a>
        </AppNavItem>
        {SESSION_ROWS.slice(0, Math.min(sessions, shown)).map(
          ([title, initials, state], index) => (
            <AppNavItem
              key={title}
              only="open"
              icon={tile(initials)}
              end={status(state)}
              asChild={true}
            >
              <a href={`/tasks/${index}`}>{title}</a>
            </AppNavItem>
          ),
        )}
        <AppNavMore total={sessions} shown={shown}>
          {(more) => <a href="/tasks">{`${more}개 더 보기`}</a>}
        </AppNavMore>
      </AppNavGroup>
    </Shell>
  );
}

function SettingsNav(): JSX.Element {
  return (
    <Shell
      side="admin"
      collapsed={false}
      foot={
        <AppNavItem
          variant="back"
          icon={<ArrowLeft aria-hidden="true" />}
          asChild={true}
        >
          <a href="/admin/0">관리로 돌아가기</a>
        </AppNavItem>
      }
    >
      <AppNavTitle>워크스페이스 설정</AppNavTitle>
      {SETTINGS_GROUPS.map(([group, rows], at) => (
        <AppNavGroup key={group} label={group}>
          {rows.map(([label, Icon], index) => (
            <AppNavItem
              key={label}
              icon={<Icon aria-hidden="true" />}
              current={label === "일반"}
              asChild={true}
            >
              <a href={`/settings/${at}/${index}`}>{label}</a>
            </AppNavItem>
          ))}
        </AppNavGroup>
      ))}
    </Shell>
  );
}

export function AppNavExamples(): JSX.Element {
  return (
    <div className="gallery__row">
      <AdminNav collapsed={false} />
      <AdminNav collapsed={true} />
      <WorkNav collapsed={false} />
      <WorkNav collapsed={true} />
      <SettingsNav />
      {/* Long lists. Open, each ends in a row saying how many more; folded, a two-figure total grows into the rail, a three-figure one stops inside its edge. */}
      <WorkNav collapsed={false} agents={30} sessions={128} />
      <WorkNav collapsed={true} agents={30} sessions={128} />
    </div>
  );
}
