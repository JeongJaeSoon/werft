import {
  Archive,
  ArrowUpRight,
  Bot,
  Ellipsis,
  Gauge,
  Globe,
  House,
  MessagesSquare,
  PanelRight,
  Pencil,
  Settings,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { type JSX, useState } from "react";

import { ChatList, ChatMessage } from "../patterns/chat.tsx";
import { Combobox, type ComboboxOption } from "../patterns/combobox.tsx";
import {
  CommandSearch,
  type CommandSearchItem,
} from "../patterns/command-search.tsx";
import { DiffStat } from "../patterns/compact-list.tsx";
import { ConfirmDialog } from "../patterns/confirm-dialog.tsx";
import { DangerZone, DangerZoneRow } from "../patterns/danger-zone.tsx";
import { DestructiveActionDialog } from "../patterns/destructive-action-dialog.tsx";
import {
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  DetailPanelTrigger,
} from "../patterns/detail-panel.tsx";
import { EmptyState } from "../patterns/empty-state.tsx";
import { ErrorState } from "../patterns/error-state.tsx";
import { KeyValueList } from "../patterns/key-value-list.tsx";
import { Pagination } from "../patterns/pagination.tsx";
import { RequestCard } from "../patterns/request-card.tsx";
import { SideNavSections } from "../patterns/side-nav.tsx";
import { StatCard } from "../patterns/stat-card.tsx";
import { Avatar, avatarInitials } from "../primitives/avatar.tsx";
import { Badge } from "../primitives/badge.tsx";
import { Button } from "../primitives/button.tsx";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "../primitives/card.tsx";
import { Checkbox } from "../primitives/checkbox.tsx";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "../primitives/field.tsx";
import { Input } from "../primitives/input.tsx";
import { MenuItem } from "../primitives/menu-item.tsx";
import {
  NativeSelect,
  NativeSelectOption,
} from "../primitives/native-select.tsx";
import { RadioGroup, RadioGroupItem } from "../primitives/radio-group.tsx";
import { RemoveButton } from "../primitives/remove-button.tsx";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "../primitives/segmented-control.tsx";
import { Skeleton } from "../primitives/skeleton.tsx";
import { StatusDot } from "../primitives/status-dot.tsx";
import { Switch } from "../primitives/switch.tsx";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  TableSum,
} from "../primitives/table.tsx";
import { Tabs, TabsList, TabsTrigger } from "../primitives/tabs.tsx";
import { Textarea } from "../primitives/textarea.tsx";
import { AppNavExamples } from "./app-nav-examples.tsx";
import { PhoneNavExamples } from "./phone-nav-examples.tsx";

/*
 * One render that touches every token and every component state, so a
 * snapshot catches drift. Everything in it is fixed — no clocks, no ids, no randomness — or the
 * snapshot would be noise. The contracts-typed pieces have their own gallery
 * in packages/react/src/components.
 */

function noop(): void {}

const searchAvatar = (name: string) => (
  <Avatar
    shape="square"
    tone={1}
    initials={avatarInitials(name)}
    className="rounded-[var(--werft-radius-sm)]"
  />
);

// The menu search's rows: agents and sessions, then the menus, then the
// settings with their group.
const MENU_SEARCH_ITEMS: readonly CommandSearchItem[] = [
  {
    id: "agent",
    group: "에이전트",
    label: "배포 지기",
    sub: "릴리스와 배포를 돕습니다",
    icon: searchAvatar("배포 지기"),
  },
  {
    id: "session",
    group: "세션",
    label: "결제 웹훅 재시도 고치기",
    sub: "배포 지기 · 3bb67940",
    icon: searchAvatar("배포 지기"),
    end: (
      <>
        <StatusDot status="wait" />
        <span className="sr-only">, 답을 기다림</span>
      </>
    ),
  },
  { id: "dm", label: "대화", icon: <MessagesSquare aria-hidden="true" /> },
  { id: "home", label: "홈", icon: <House aria-hidden="true" /> },
  { id: "agents", label: "에이전트", icon: <Bot aria-hidden="true" /> },
  {
    id: "operations",
    label: "사용량·한도",
    icon: <Gauge aria-hidden="true" />,
  },
  { id: "members", label: "구성원", icon: <Users aria-hidden="true" /> },
  {
    id: "general",
    label: "일반",
    sub: "워크스페이스",
    icon: <Settings aria-hidden="true" />,
  },
  {
    id: "mcp",
    label: "MCP 서버",
    sub: "연결·도구",
    icon: <Settings aria-hidden="true" />,
  },
  {
    id: "preferences",
    label: "언어·테마",
    sub: "개인 설정",
    icon: <Globe aria-hidden="true" />,
  },
].map((item) => ({ group: "화면", ...item }));

const BUTTON_VARIANTS = [
  ["default", "기본"],
  ["outline", "테두리"],
  ["secondary", "보조"],
  ["ghost", "조용히"],
  ["destructive", "삭제"],
  ["danger", "위험"],
  ["link", "링크"],
] as const;

const CHECKBOX_STATES: readonly (readonly [
  string,
  boolean | "indeterminate",
  boolean,
])[] = [
  ["알림 받기", false, false],
  ["기록 보관", true, false],
  ["일부 선택", "indeterminate", false],
  ["관리자만", false, true],
  ["잠긴 선택", true, true],
];

const RADIO_STATES = [
  ["keep", "보관", false],
  ["delete", "삭제", false],
  ["export", "내보내기 (준비 중)", true],
] as const;

const SWITCH_STATES = [
  ["게스트 허용", true, "enabled"],
  ["알림", false, "enabled"],
  ["잠긴 켜짐", true, "disabled"],
  ["잠긴 꺼짐", false, "disabled"],
  ["저장 중", true, "busy"],
] as const;

const TABLE_ROWS = [
  [
    "결제 서버 장애 대응 회고와 다음 분기 재발 방지 계획을 한 문서로 정리하기",
    "운영 도우미",
    "진행 중",
    "3분 전",
    "$8.40",
  ],
  ["배포 점검", "릴리스 담당", "답변 대기", "1시간 전", "$4.20"],
  ["청구서 문의 답장", "결제 담당", "마침", "어제", "$1.50"],
] as const;

const COMBOBOX_OPTIONS: readonly ComboboxOption[] = [
  { value: "acme/werft-agent", label: "acme/werft-agent" },
  {
    value: "acme/billing",
    label: "acme/billing",
    description: "청구서와 환불을 처리합니다",
  },
  { value: "acme/archive", label: "acme/archive", disabled: true },
];

const PANEL_ROWS = [
  "결제 오류 재현",
  "환불 정책 문서 정리",
  "주간 지표 요약",
] as const;

const PANEL_FACTS = [
  { label: "에이전트", value: "결제 담당" },
  { label: "요청한 사람", value: "김하늘" },
  { label: "시작", value: "12월 16일 14:02" },
  { label: "비용", value: "$0.42" },
] as const;

/** A list's panel opens from the picked row when the layout is under 1120px. */
function PanelListDemo(): JSX.Element {
  const [picked, setPicked] = useState<string>(PANEL_ROWS[0]);
  const [open, setOpen] = useState(false);
  return (
    <DetailPanelRoot open={open} onOpenChange={setOpen}>
      <DetailLayout>
        <ul className="m-0 list-none p-0">
          {PANEL_ROWS.map((row) => (
            <li key={row} className="border-b">
              <button
                type="button"
                className="w-full py-3 text-left"
                onClick={() => {
                  setPicked(row);
                  setOpen(true);
                }}
              >
                {row}
              </button>
            </li>
          ))}
        </ul>
        <DetailPanel label="세션 상세" closeLabel="닫기">
          <h3 className="m-0 font-medium text-body">{picked}</h3>
          <KeyValueList className="mt-3" items={PANEL_FACTS} />
        </DetailPanel>
      </DetailLayout>
    </DetailPanelRoot>
  );
}

export interface GalleryProps {
  /** Rendered open so the snapshot covers dialog layout at every width. */
  readonly openDialog?: "confirm" | "destructive" | "command" | undefined;
}

export function Gallery({ openDialog }: GalleryProps = {}): JSX.Element {
  return (
    <div className="gallery">
      <h2>Empty · Error · Skeleton</h2>
      <EmptyState
        title="아직 세션이 없습니다"
        description="에이전트에게 첫 지시를 보내면 여기에 쌓입니다."
        action={<Button type="button">새 세션</Button>}
        secondaryAction={
          <Button type="button" variant="ghost">
            에이전트 보기
          </Button>
        }
      />
      <ErrorState
        guidance="보관된 세션입니다 — 새 세션으로 이어가세요."
        message="session is closed"
        code="SESSION_CLOSED"
        retry={noop}
        evidenceLink={{ href: "/sessions/01J8Z5/journal" }}
      />
      <Skeleton lines={3} label="불러오는 중" />
      <Skeleton shape="circle" label="불러오는 중" />
      <Skeleton shape="block" height="6rem" label="불러오는 중" />

      <h2>Button · Badge · Card</h2>
      {/* Each variant at rest, disabled and aria-disabled (busy): one 0.5 fade. */}
      {BUTTON_VARIANTS.map(([variant, label]) => (
        <div key={variant} className="gallery__row">
          <Button type="button" variant={variant}>
            {label}
          </Button>
          <Button type="button" variant={variant} disabled={true}>
            {label} 비활성
          </Button>
          <Button type="button" variant={variant} aria-disabled={true}>
            {label} 저장 중
          </Button>
        </div>
      ))}
      <div className="gallery__row">
        <Button type="button" size="sm">
          작게
        </Button>
        <Button type="button" size="icon" aria-label="더 보기">
          <Ellipsis aria-hidden="true" />
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="닫기">
          <X aria-hidden="true" />
        </Button>
        <Button type="button" size="icon" disabled={true} aria-label="잠김">
          <Ellipsis aria-hidden="true" />
        </Button>
        <Button asChild={true} variant="outline">
          <a href="/agents">링크를 버튼처럼</a>
        </Button>
      </div>
      <div className="gallery__row">
        <Badge variant="gray">초안</Badge>
        <Badge variant="blue">진행 중</Badge>
        <Badge variant="green">연결됨</Badge>
        <Badge variant="amber">확인 필요</Badge>
        <Badge variant="red">실패</Badge>
        <Badge variant="mono">claude-sonnet</Badge>
      </div>

      <h2>Input · Textarea · NativeSelect</h2>
      <FieldGroup>
        <Field>
          <FieldLabel>에이전트 이름</FieldLabel>
          <Input defaultValue="결제 담당" />
        </Field>
        <Field>
          <FieldLabel>브랜치</FieldLabel>
          <Input defaultValue="main main" aria-invalid={true} />
          <FieldError>브랜치 이름에 공백을 쓸 수 없습니다.</FieldError>
        </Field>
        <Field>
          <FieldLabel>저장소</FieldLabel>
          <Input defaultValue="acme/werft-agent" disabled={true} />
        </Field>
        <Field>
          <FieldLabel>지시</FieldLabel>
          <Textarea defaultValue="청구서 문의에 답합니다." />
        </Field>
        <Field>
          <FieldLabel>빈 지시</FieldLabel>
          <Textarea aria-invalid={true} />
        </Field>
        <Field>
          <FieldLabel>잠긴 지시</FieldLabel>
          <Textarea defaultValue="보관된 에이전트입니다." disabled={true} />
        </Field>
        {(["default", "invalid", "disabled"] as const).map((state) => (
          <Field key={state}>
            <FieldLabel>모델 ({state})</FieldLabel>
            <NativeSelect
              defaultValue="sonnet"
              aria-invalid={state === "invalid" || undefined}
              disabled={state === "disabled"}
            >
              <NativeSelectOption value="sonnet">
                claude-sonnet
              </NativeSelectOption>
              <NativeSelectOption value="haiku">
                claude-haiku
              </NativeSelectOption>
            </NativeSelect>
          </Field>
        ))}
      </FieldGroup>

      <h2>Checkbox · Radio · Switch</h2>
      <div className="gallery__row">
        {CHECKBOX_STATES.map(([label, checked, disabled]) => (
          <Field key={label} orientation="horizontal" className="w-fit">
            <Checkbox defaultChecked={checked} disabled={disabled} />
            <FieldLabel>{label}</FieldLabel>
          </Field>
        ))}
      </div>
      <RadioGroup aria-label="세션 기록" defaultValue="keep">
        {RADIO_STATES.map(([value, label, disabled]) => (
          <Field key={value} orientation="horizontal" className="w-fit">
            <RadioGroupItem value={value} disabled={disabled} />
            <FieldLabel>{label}</FieldLabel>
          </Field>
        ))}
      </RadioGroup>
      <div className="gallery__row">
        {SWITCH_STATES.map(([label, checked, state]) => (
          <Field key={label} orientation="horizontal" className="w-fit">
            <Switch
              defaultChecked={checked}
              disabled={state === "disabled"}
              aria-disabled={state === "busy" || undefined}
            />
            <FieldLabel>{label}</FieldLabel>
          </Field>
        ))}
      </div>

      <h2>Tabs</h2>
      {(["default", "line"] as const).map((variant) => (
        <Tabs key={variant} defaultValue="sessions">
          <TabsList variant={variant} aria-label={`탭 (${variant})`}>
            <TabsTrigger value="sessions" count={3}>
              세션
            </TabsTrigger>
            <TabsTrigger value="keys">키</TabsTrigger>
            <TabsTrigger value="audit" disabled={true}>
              감사 기록
            </TabsTrigger>
          </TabsList>
        </Tabs>
      ))}

      <h2>SegmentedControl</h2>
      {/* The prototype's language choice (settings, preferences). */}
      <SegmentedControl aria-label="언어" value="ko" onValueChange={noop}>
        <SegmentedControlItem value="ko">한국어</SegmentedControlItem>
        <SegmentedControlItem value="en">English</SegmentedControlItem>
        <SegmentedControlItem value="ja">日本語</SegmentedControlItem>
      </SegmentedControl>

      <h2>MenuItem · RemoveButton · Combobox</h2>
      <div className="w-56 rounded-card border bg-popover p-1 shadow-pop">
        <MenuItem>
          <Pencil aria-hidden="true" />
          이름 바꾸기
        </MenuItem>
        <MenuItem asChild={true}>
          <a href="/agents/agt_01">
            <ArrowUpRight aria-hidden="true" />
            에이전트 열기
          </a>
        </MenuItem>
        <MenuItem aria-disabled={true}>
          <Archive aria-hidden="true" />
          보관 (권한 없음)
        </MenuItem>
        <MenuItem tone="danger">
          <Trash2 aria-hidden="true" />
          삭제
        </MenuItem>
      </div>
      <ul className="gallery__row m-0 list-none p-0">
        {["김민지", "owner@example.com"].map((name, index) => (
          <li
            key={name}
            className="inline-flex items-center gap-1 rounded-full border bg-surface-sunken py-0.5 ps-2.5 pe-0.5 text-caption"
          >
            {name}
            <RemoveButton aria-label={`${name} 빼기`} disabled={index === 1} />
          </li>
        ))}
      </ul>
      <Field className="max-w-80">
        <FieldLabel>저장소 고르기</FieldLabel>
        <Combobox
          options={COMBOBOX_OPTIONS}
          emptyMessage="맞는 저장소가 없습니다"
          placeholder="acme/…"
        />
      </Field>

      <h2>대화 부품</h2>
      <ChatList>
        <li>
          <ChatMessage side="other" author="deploy" time="14:02">
            배포 전에 확인할 것이 하나 있습니다.
          </ChatMessage>
        </li>
        <li>
          <ChatMessage side="self" author="나" time="14:03">
            진행해 주세요.
          </ChatMessage>
        </li>
      </ChatList>
      <RequestCard
        titleId="gallery-request"
        icon={ShieldCheck}
        title="승인 대기"
        subject="Bash"
        slot="approval-card"
      >
        <p className="m-0 text-control">git push origin main</p>
        <div className="mt-1 flex justify-end gap-2">
          <Button type="button" size="sm">
            허용
          </Button>
          <Button type="button" variant="outline" size="sm">
            거절
          </Button>
        </div>
      </RequestCard>
      <DiffStat additions={8} deletions={3} />

      <h2>StatCard</h2>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-3">
        <StatCard
          label="이번 주 세션"
          value="128"
          description="지난주보다 12 많음"
        />
        <StatCard label="연결된 저장소" value="7" outOf="10" />
        <StatCard label="실패한 턴" value="—" muted={true} />
      </div>

      <h2>DangerZone</h2>
      <DangerZone title="위험 구역">
        <DangerZoneRow
          title="팀 삭제"
          description="팀과 구성원 목록이 지워집니다. 되돌릴 수 없습니다."
          actionLabel="삭제"
          onAction={() => {}}
        />
        <DangerZoneRow
          title="GitHub App 삭제"
          description="저장소는 clone할 수 없게 됩니다."
          actionLabel="삭제"
          onAction={() => {}}
          reason="연결된 에이전트가 있습니다"
        />
      </DangerZone>
      <Card>
        <CardHeader>
          <CardTitle>결제 담당</CardTitle>
          <CardDescription>
            청구서 문의에 답하고 환불을 접수합니다.
          </CardDescription>
          <CardAction>
            <Badge variant="gray">초안</Badge>
          </CardAction>
        </CardHeader>
        <CardContent>
          {/* An unbreakable identifier, as in the StatusLabel row above. */}
          <p className="break-all font-mono text-sm">{`agt_${"0".repeat(60)}`}</p>
        </CardContent>
        <CardFooter className="gap-2">
          <Button type="button">이어서 설정</Button>
          <Button type="button" variant="ghost">
            나중에
          </Button>
        </CardFooter>
      </Card>

      <h2>SideNavSections</h2>
      <SideNavSections
        aria-label="Slack 구역"
        closeLabel="닫기"
        groups={[
          {
            items: [
              { id: "gallery-app", label: "앱" },
              { id: "gallery-channels", label: "채널" },
            ],
          },
          {
            label: "관리",
            items: [{ id: "gallery-danger", label: "위험 구역" }],
          },
        ]}
      >
        <div className="flex flex-col gap-8">
          {[
            ["gallery-app", "앱"],
            ["gallery-channels", "채널"],
            ["gallery-danger", "위험 구역"],
          ].map(([id, title]) => (
            <section key={id} id={id} tabIndex={-1}>
              <h3>{title}</h3>
              <p>청구서 문의에 답하고 환불을 접수합니다.</p>
            </section>
          ))}
        </div>
      </SideNavSections>

      <h2>Table · Pagination</h2>
      {/* Cost is the last column with its sum under it; the long title ends in "…". */}
      <div>
        <TableContainer label="세션">
          <Table stackOnPhone={true}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">제목</TableHead>
                <TableHead scope="col">에이전트</TableHead>
                <TableHead scope="col" variant="nowrap">
                  상태
                </TableHead>
                <TableHead scope="col" variant="nowrap">
                  언제
                </TableHead>
                <TableHead scope="col" variant="numeric">
                  비용
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {TABLE_ROWS.map(([title, agent, state, when, cost]) => (
                <TableRow key={title}>
                  <TableCell
                    summary={`${agent} · ${state} · ${when} · ${cost}`}
                  >
                    {title}
                  </TableCell>
                  <TableCell>{agent}</TableCell>
                  <TableCell variant="nowrap">{state}</TableCell>
                  <TableCell variant="nowrap">{when}</TableCell>
                  <TableCell variant="numeric">{cost}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell>3개</TableCell>
                <TableCell />
                <TableCell />
                <TableCell variant="numeric">비용 합계</TableCell>
                <TableCell variant="numeric" keepOnPhone={true}>
                  <TableSum label="비용 합계">$14.10</TableSum>
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </TableContainer>
        <Pagination
          className="mt-3"
          page={2}
          pageCount={26}
          onPageChange={noop}
          range="312개 가운데 13–24"
          messages={{
            label: "쪽 이동",
            previous: "이전",
            next: "다음",
            page: (page) => `${page}쪽`,
          }}
        />
      </div>
      <TableContainer label="채널" framed={true}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">채널</TableHead>
              <TableHead scope="col" variant="switch">
                듣기
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {["#general", "#billing-alerts"].map((channel, index) => (
              <TableRow key={channel}>
                <TableCell>{channel}</TableCell>
                <TableCell variant="switch">
                  <Switch
                    defaultChecked={index === 0}
                    aria-label={`${channel} 듣기`}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <h2>AppNav</h2>
      <AppNavExamples />

      <h2>Phone nav</h2>
      <PhoneNavExamples />

      <h2>Dialog</h2>
      <ConfirmDialog
        open={openDialog === "confirm"}
        onOpenChange={noop}
        title="세션을 일시 정지할까요?"
        consequence="실행 중인 턴은 마무리하고, 대기 중인 지시는 그대로 남습니다."
        confirmLabel="일시 정지"
        onConfirm={noop}
      />
      <DestructiveActionDialog
        open={openDialog === "destructive"}
        onOpenChange={noop}
        title="에이전트를 보관할까요?"
        consequence="카드와 release가 비활성화되고, 끝나지 않은 세션은 종료됩니다."
        resourceName="결제 담당"
        confirmLabel="보관"
        onConfirm={noop}
      />
      <CommandSearch
        open={openDialog === "command"}
        onOpenChange={noop}
        items={MENU_SEARCH_ITEMS}
        onSelect={noop}
        label="검색"
        placeholder="에이전트, 세션, 화면 찾기"
        emptyMessage="찾은 것이 없습니다"
        hint="↑↓ 고르기 · Enter 열기 · Esc 닫기"
        resultCountMessage={(count) => `${count}개 찾음`}
      />

      <h2>DetailPanel · Sheet</h2>
      <PanelListDemo />
      {/* Below 1024px the conversation's panel is gone and its button opens it. */}
      <DetailPanelRoot>
        <div className="gallery__row">
          <DetailPanelTrigger asChild={true}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="옆 칸 열기"
            >
              <PanelRight aria-hidden="true" />
            </Button>
          </DetailPanelTrigger>
        </div>
        <DetailLayout beside="chat">
          <p className="m-0">
            결제 오류를 재현했습니다. 카드 승인 단계에서 시간 초과가 납니다.
          </p>
          <DetailPanel label="세션 정보" closeLabel="닫기">
            <KeyValueList className="mt-3" items={PANEL_FACTS} />
          </DetailPanel>
        </DetailLayout>
      </DetailPanelRoot>
    </div>
  );
}
