import {
  Activity,
  ArrowLeft,
  BookOpen,
  Bot,
  FileText,
  Globe,
  IdCard,
  Inbox,
  KeyRound,
  LayoutDashboard,
  List,
  Lock,
  type LucideIcon,
  MessageSquare,
  Search,
  Server,
  Settings,
  Shield,
  SlidersHorizontal,
  SquarePen,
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
  AppNavTitle,
  useAppNavRows,
} from "../patterns/app-nav.tsx";
import { Avatar } from "../primitives/avatar.tsx";
import { StatusDot, type StatusDotStatus } from "../primitives/status-dot.tsx";

/*
 * The sidebar in the five shapes the console draws it in, with the rows of
 * the design prototype in its order, so each row's place can be measured
 * against it: the menu, open and folded, and the settings list. Each stands
 * in a box as tall as the window it was measured in.
 */

function noop(): void {}

const UNDER_ROWS: readonly (readonly [string, LucideIcon])[] = [
  ["세션", List],
  ["현황", LayoutDashboard],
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

const SETTINGS_GROUPS: readonly (readonly [
  string,
  readonly (readonly [string, LucideIcon])[],
])[] = [
  [
    "기본",
    [
      ["일반", IdCard],
      ["AI 모델", Bot],
      ["스킬", BookOpen],
    ],
  ],
  [
    "연결",
    [
      ["MCP 서버", Server],
      ["비밀 값", KeyRound],
      ["모니터링", Activity],
    ],
  ],
  [
    "실행 환경",
    [
      ["외부 사이트 접속", Globe],
      ["세션 규칙", SlidersHorizontal],
      ["응답 서버", MessageSquare],
    ],
  ],
  [
    "관리",
    [
      ["역할과 권한", Shield],
      ["로그인", Lock],
      ["감사 기록", FileText],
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
  return <Avatar shape="square" initials={initials} />;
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
  collapsed,
  under,
  foot,
  listRef,
  children,
}: {
  readonly collapsed: boolean;
  /** The rows between the list and the foot. */
  readonly under?: ReactNode;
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
        {under}
        <AppNavFoot>
          {foot}
          <AppNavItem
            icon={<Avatar initials="서윤" />}
            end={<span className="text-subtle-foreground">오너</span>}
            asChild={true}
          >
            <a href="/account">정서윤</a>
          </AppNavItem>
        </AppNavFoot>
      </AppNav>
    </div>
  );
}

function MenuNav({
  collapsed,
  agents = 4,
}: {
  readonly collapsed: boolean;
  /** The list's total, past the rows shown. */
  readonly agents?: number;
}): JSX.Element {
  const { ref, shown } = useAppNavRows([agents]);
  return (
    <Shell
      collapsed={collapsed}
      listRef={ref}
      under={
        <nav aria-label="더보기" className="mt-2 flex flex-col gap-0.5">
          {UNDER_ROWS.map(([label, Icon]) => (
            <AppNavItem
              key={label}
              icon={<Icon aria-hidden="true" />}
              asChild={true}
            >
              <a href={`/${label}`}>{label}</a>
            </AppNavItem>
          ))}
        </nav>
      }
    >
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
    </Shell>
  );
}

function SettingsNav(): JSX.Element {
  return (
    <Shell
      collapsed={false}
      foot={
        <AppNavItem
          variant="back"
          icon={<ArrowLeft aria-hidden="true" />}
          asChild={true}
        >
          <a href="/inbox">메뉴로 돌아가기</a>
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
      <MenuNav collapsed={false} />
      <MenuNav collapsed={true} />
      <SettingsNav />
      {/* Long lists. Open, one ends in a row saying how many more; folded, a two-figure total grows into the rail, a three-figure one stops inside its edge. */}
      <MenuNav collapsed={false} agents={30} />
      <MenuNav collapsed={true} agents={30} />
      <MenuNav collapsed={true} agents={128} />
    </div>
  );
}
