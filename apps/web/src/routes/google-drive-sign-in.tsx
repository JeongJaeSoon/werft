import { useNavigate, useParams } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import { GOOGLE_DRIVE_MCP } from "@werft-ai/contracts";
import {
  Alert,
  AlertDescription,
  Button,
  Code,
  CopyButton,
  Field,
  FieldLabel,
  FormActions,
  Input,
  SettingsSection,
} from "@werft-ai/ui";
import { useState } from "react";
import { isGoogleDrive } from "../components/mcp-server-mark.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import {
  ApisStep,
  GOOGLE_CLOUD,
  OutsideLink,
  StepRow,
} from "./google-drive-connect.tsx";
import { McpServerPage } from "./settings-mcp-server.tsx";
import {
  type ListedMcpServer,
  useServerWrite,
} from "./workspace-mcp-servers.tsx";

/** Sets up, once, the OAuth client everyone's Google sign-in goes through. */
export function GoogleDriveSignInScreen() {
  const { t } = useI18n();
  const { serverId } = useParams({
    from: "/authed/settings/workspace/mcp-servers/$serverId/sign-in",
  });
  return (
    <McpServerPage
      serverId={serverId}
      under={{ title: t("drive.setup"), description: t("drive.setup.body") }}
    >
      {(server) =>
        isGoogleDrive(server) ? (
          <SignInSetup key={server.id} server={server} />
        ) : (
          <StatusScreen kind="not-found" />
        )
      }
    </McpServerPage>
  );
}

function SignInSetup({ server }: { readonly server: ListedMcpServer }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [refusal, setRefusal] = useState<Outcome | null>(null);
  const clientId = server.oauth?.client_id ?? "";
  const redirect = server.redirect_uri ?? "";
  const back = (driveSignInSaved: boolean) =>
    void navigate({
      to: "/settings/workspace/mcp-servers/$serverId",
      params: { serverId: server.id },
      state: (previous) => ({ ...previous, driveSignInSaved }),
    });
  const save = useServerWrite(
    (client, body: { client_id: string; client_secret: string }) =>
      unwrap(
        client.PUT("/v1/workspace/mcp-servers/{id}/oauth-client", {
          params: { path: { id: server.id } },
          body,
        }),
      ),
    {
      onDone: () => back(true),
      onRefused: (text) => setRefusal({ kind: "error", text }),
    },
  );
  return (
    <>
      <SettingsSection
        title={t("drive.setup.cloud")}
        rows={
          <>
            <StepRow
              number={1}
              title={t("drive.setup.project")}
              description={t("drive.setup.projectBody")}
              action={
                <OutsideLink href={GOOGLE_CLOUD.projects}>
                  {t("drive.setup.projectOpen")}
                </OutsideLink>
              }
            />
            <ApisStep number={2} />
            <StepRow
              number={3}
              title={t("drive.setup.audience")}
              description={t("drive.setup.audienceBody")}
              action={
                <OutsideLink href={GOOGLE_CLOUD.audience}>
                  {t("drive.setup.audienceOpen")}
                </OutsideLink>
              }
            />
            <StepRow
              number={4}
              title={t("drive.setup.scope")}
              meta={
                <Code className="w-fit wrap-anywhere leading-5!">
                  {GOOGLE_DRIVE_MCP.scope}
                </Code>
              }
              action={
                <CopyButton
                  value={GOOGLE_DRIVE_MCP.scope}
                  label={t("drive.setup.scopeCopy")}
                  copiedLabel={t("drive.share.copied")}
                  variant="outline"
                  size="sm"
                />
              }
            />
            <StepRow
              number={5}
              title={t("drive.setup.client")}
              description={t("drive.setup.clientBody")}
              meta={
                <Code className="w-fit wrap-anywhere leading-5!">
                  {redirect}
                </Code>
              }
              action={
                <CopyButton
                  value={redirect}
                  label={t("drive.setup.redirectCopy")}
                  copiedLabel={t("drive.share.copied")}
                  variant="outline"
                  size="sm"
                />
              }
            />
          </>
        }
      />
      <SettingsSection
        title={t("drive.setup.values")}
        description={t("drive.setup.valuesBody")}
        box
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (save.isPending) return;
            const form = new FormData(event.currentTarget);
            setRefusal(null);
            save.mutate(
              {
                client_id: String(form.get("client_id")).trim(),
                client_secret: String(form.get("client_secret")),
              },
              // The settled write and its secret leave the mutation cache.
              { onSettled: () => save.reset() },
            );
          }}
        >
          {clientId === "" ? null : (
            <Alert variant="amber">
              <AlertDescription>{t("drive.setup.replaces")}</AlertDescription>
            </Alert>
          )}
          <OutcomeLine outcome={refusal} live />
          <Field className="max-w-140">
            <FieldLabel>{t("drive.setup.clientId")}</FieldLabel>
            <Input
              name="client_id"
              required
              maxLength={512}
              autoComplete="off"
              spellCheck={false}
              defaultValue={clientId}
            />
          </Field>
          <Field className="max-w-140">
            <FieldLabel>{t("drive.setup.clientSecret")}</FieldLabel>
            <Input
              name="client_secret"
              type="password"
              required
              minLength={8}
              maxLength={16 * 1024}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <FormActions>
            <Button type="button" variant="outline" onClick={() => back(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" aria-disabled={save.isPending || undefined}>
              {t(save.isPending ? "settings.saving" : "settings.save")}
            </Button>
          </FormActions>
        </form>
      </SettingsSection>
    </>
  );
}
