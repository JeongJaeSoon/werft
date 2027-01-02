import { useNavigate, useParams } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import { GOOGLE_DRIVE_MCP } from "@werft-ai/core";
import {
  Alert,
  AlertDescription,
  Button,
  CopyField,
  DisabledReason,
  Field,
  FieldLabel,
  SettingInput,
  StepActions,
  Steps,
} from "@werft-ai/ui";
import { useState } from "react";
import { isGoogleDrive } from "../components/mcp-server-mark.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import {
  apisStep,
  GOOGLE_CLOUD,
  OutsideLink,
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
  const [filled, setFilled] = useState(false);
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
    <Steps
      completedLabel={t("common.done")}
      items={[
        {
          id: "project",
          title: t("drive.setup.project"),
          description: t("drive.setup.projectBody"),
          body: (
            <StepActions>
              <OutsideLink href={GOOGLE_CLOUD.projects}>
                {t("drive.setup.projectOpen")}
              </OutsideLink>
            </StepActions>
          ),
        },
        apisStep(t),
        {
          id: "audience",
          title: t("drive.setup.audience"),
          description: t("drive.setup.audienceBody"),
          body: (
            <StepActions>
              <OutsideLink href={GOOGLE_CLOUD.audience}>
                {t("drive.setup.audienceOpen")}
              </OutsideLink>
            </StepActions>
          ),
        },
        {
          id: "scope",
          title: t("drive.setup.scope"),
          description: t("drive.steps.scope"),
          body: (
            <>
              <StepActions>
                <OutsideLink href={GOOGLE_CLOUD.scopes}>
                  {t("drive.steps.scopeOpen")}
                </OutsideLink>
              </StepActions>
              <CopyField
                value={GOOGLE_DRIVE_MCP.scope}
                name={t("drive.steps.scopeValue")}
                caption={t("drive.steps.scopeValue")}
                label={t("slack.copy")}
                copiedLabel={t("drive.share.copied")}
              />
            </>
          ),
        },
        {
          id: "client",
          title: t("drive.setup.client"),
          description: t("drive.steps.client"),
          body: (
            <>
              <StepActions>
                <OutsideLink href={GOOGLE_CLOUD.clients}>
                  {t("drive.steps.clientOpen")}
                </OutsideLink>
              </StepActions>
              <CopyField
                value={redirect}
                name={t("drive.steps.redirect")}
                caption={t("drive.steps.redirect")}
                label={t("slack.copy")}
                copiedLabel={t("drive.share.copied")}
              />
            </>
          ),
        },
        {
          id: "values",
          title: t("drive.steps.values"),
          description: t("drive.setup.valuesBody"),
          // The one step the server knows about.
          state: clientId === "" ? "open" : "done",
          body: (
            <form
              className="flex flex-col gap-4"
              onInput={(event) =>
                setFilled(
                  [...event.currentTarget.querySelectorAll("input")].every(
                    (input) => input.value.trim() !== "",
                  ),
                )
              }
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
                  <AlertDescription>
                    {t("drive.setup.replaces")}
                  </AlertDescription>
                </Alert>
              )}
              <OutcomeLine outcome={refusal} live />
              <Field>
                <FieldLabel>{t("drive.setup.clientId")}</FieldLabel>
                <SettingInput
                  kind="text"
                  name="client_id"
                  required
                  maxLength={512}
                  autoComplete="off"
                  defaultValue={clientId}
                />
              </Field>
              <Field>
                <FieldLabel>{t("drive.setup.clientSecret")}</FieldLabel>
                <SettingInput
                  kind="secret"
                  name="client_secret"
                  required
                  minLength={8}
                  maxLength={16 * 1024}
                  autoComplete="off"
                />
              </Field>
              <StepActions>
                <DisabledReason
                  mode="control"
                  reason={filled ? undefined : t("drive.steps.missing")}
                >
                  <Button
                    type="submit"
                    aria-disabled={save.isPending || undefined}
                  >
                    {t(save.isPending ? "settings.saving" : "settings.save")}
                  </Button>
                </DisabledReason>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => back(false)}
                >
                  {t("common.cancel")}
                </Button>
              </StepActions>
            </form>
          ),
        },
      ]}
    />
  );
}
