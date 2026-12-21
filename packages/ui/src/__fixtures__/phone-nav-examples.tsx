import {
  Bot,
  ChevronLeft,
  Globe,
  Inbox,
  LayoutDashboard,
  List,
  LogOut,
  Menu,
  SquarePen,
  Users,
} from "lucide-react";
import type { JSX } from "react";

import {
  PhoneHeader,
  PhoneHeaderButton,
  PhoneMenu,
  PhoneMenuRow,
  PhoneMenuTile,
  PhoneTab,
  PhoneTabBar,
} from "../patterns/phone-nav.tsx";
import { Avatar } from "../primitives/avatar.tsx";
import { Badge } from "../primitives/badge.tsx";
import { ItemCount } from "../primitives/item-count.tsx";

/*
 * The phone's frame as the console draws it at 390, in the prototype's words:
 * a work page's header with its [New conversation], an admin page's header
 * with the way back, the tab line with the inbox current, and the rows of the
 * "More" page. The header and the tab line are put in the flow here, and
 * shown at every width, so each can be measured where it stands.
 */

const IN_FLOW_HEADER = "static md:flex";
const IN_FLOW_TABS = "relative md:grid";

const TABS = [
  { label: "수신함", icon: Inbox, count: 5, current: true },
  { label: "에이전트", icon: Bot },
  { label: "세션", icon: List },
  { label: "더보기", icon: Menu },
] as const;

export function PhoneNavExamples(): JSX.Element {
  return (
    <div
      data-example="phone-nav"
      className="flex w-full max-w-[390px] flex-col gap-6 border bg-surface"
    >
      <PhoneHeader
        className={IN_FLOW_HEADER}
        title="수신함"
        actions={
          <PhoneHeaderButton aria-label="새 대화" title="새 대화">
            <SquarePen aria-hidden="true" />
          </PhoneHeaderButton>
        }
      />
      <PhoneHeader
        className={IN_FLOW_HEADER}
        back={
          <PhoneHeaderButton asChild={true} aria-label="뒤로" title="뒤로">
            <a href="#more">
              <ChevronLeft aria-hidden="true" />
            </a>
          </PhoneHeaderButton>
        }
        title="세션 관리"
      />
      <div className="px-4">
        <PhoneMenu>
          <li>
            <PhoneMenuRow
              asChild={true}
              lead={<PhoneMenuTile icon={<LayoutDashboard />} />}
              title="현황"
              description="지금 상태와 할 일"
              end={
                <ItemCount
                  count={3}
                  countLabel="할 일 3개"
                  tone="attention"
                  compact={true}
                />
              }
              chevron={true}
            >
              <a href="#overview">현황</a>
            </PhoneMenuRow>
          </li>
          <li>
            <PhoneMenuRow
              asChild={true}
              lead={<PhoneMenuTile icon={<Users />} />}
              title="구성원·팀"
              description="사람, 팀, 초대"
              chevron={true}
            >
              <a href="#members">구성원·팀</a>
            </PhoneMenuRow>
          </li>
          <li>
            <PhoneMenuRow
              lead={<Avatar initials="서윤" size="lg" />}
              title="정서윤"
              description="seoyun@hanbit.example"
              end={<Badge variant="violet">어드민</Badge>}
            />
          </li>
          <li>
            <PhoneMenuRow
              asChild={true}
              lead={<PhoneMenuTile icon={<Globe />} />}
              title="언어·테마"
              chevron={true}
            >
              <a href="#preferences">언어·테마</a>
            </PhoneMenuRow>
          </li>
          <li>
            <PhoneMenuRow
              asChild={true}
              lead={<PhoneMenuTile icon={<LogOut />} />}
              title="로그아웃"
            >
              <button type="button">로그아웃</button>
            </PhoneMenuRow>
          </li>
        </PhoneMenu>
      </div>
      <PhoneTabBar className={IN_FLOW_TABS} aria-label="탭 메뉴">
        {TABS.map((tab) => (
          <PhoneTab
            key={tab.label}
            href={`#${tab.label}`}
            icon={<tab.icon aria-hidden="true" />}
            current={"current" in tab}
            count={"count" in tab ? tab.count : undefined}
            countLabel={"count" in tab ? `답할 요청 ${tab.count}개` : undefined}
            countTone="attention"
          >
            {tab.label}
          </PhoneTab>
        ))}
      </PhoneTabBar>
    </div>
  );
}
