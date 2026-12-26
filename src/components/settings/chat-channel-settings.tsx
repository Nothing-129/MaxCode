"use client"

import { SettingsPageHeader } from "./settings-page-header"
import { useTranslations } from "next-intl"

import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ChannelListTab } from "./channel-list-tab"
import { ChannelCommandsTab } from "./channel-commands-tab"
import { ChannelEventsTab } from "./channel-events-tab"
import { ChannelOtherTab } from "./channel-other-tab"

export function ChatChannelSettings() {
  const t = useTranslations("ChatChannelSettings")

  return (
    <ScrollArea className="h-full">
      <Tabs
        data-settings-page="chat-channel"
        defaultValue="channels"
        className="w-full gap-4"
      >
        <SettingsPageHeader
          title={t("sectionTitle")}
          help={t("sectionDescription")}
        />
        <div className="min-w-0 overflow-x-auto border-b">
          <TabsList variant="line">
            <TabsTrigger value="channels">{t("tabs.channels")}</TabsTrigger>
            <TabsTrigger value="commands">{t("tabs.commands")}</TabsTrigger>
            <TabsTrigger value="events">{t("tabs.events")}</TabsTrigger>
            <TabsTrigger value="other">{t("tabs.other")}</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent data-settings-panel="" value="channels" className="mt-0">
          <ChannelListTab />
        </TabsContent>
        <TabsContent data-settings-panel="" value="commands" className="mt-0">
          <ChannelCommandsTab />
        </TabsContent>
        <TabsContent data-settings-panel="" value="events" className="mt-0">
          <ChannelEventsTab />
        </TabsContent>
        <TabsContent data-settings-panel="" value="other" className="mt-0">
          <ChannelOtherTab />
        </TabsContent>
      </Tabs>
    </ScrollArea>
  )
}
