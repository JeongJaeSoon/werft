{{/*
One pass of a scheduled job (apps/control-host/src/cli/<name>.ts) a run, on
the API image with the API's object store settings. None overlaps itself, and
none may overlap a backup. dict "root" $ "name" <name> "values" <its values>
*/}}
{{- define "ap.scheduledJob" -}}
apiVersion: batch/v1
kind: CronJob
metadata:
  name: {{ include "ap.fullname" .root }}-{{ .name }}
  labels:
    {{- include "ap.labels" (dict "root" .root "component" .name) | nindent 4 }}
spec:
  schedule: {{ .values.schedule | quote }}
  concurrencyPolicy: Forbid
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 3
  jobTemplate:
    spec:
      backoffLimit: 0
      template:
        metadata:
          labels:
            {{- include "ap.labels" (dict "root" .root "component" .name) | nindent 12 }}
            {{- include "ap.meshExcludedLabels" .root | nindent 12 }}
        spec:
          restartPolicy: Never
          # The api's: writing, holding and letting go of objects takes the
          # control plane's object store credentials.
          serviceAccountName: {{ include "ap.fullname" .root }}-api
          automountServiceAccountToken: false
          securityContext:
            {{- include "ap.podSecurityContext" .root | nindent 12 }}
          {{- include "ap.imagePullSecrets" .root | nindent 10 }}
          containers:
            - name: {{ .name }}
              image: {{ include "ap.image" (dict "root" .root "name" "controlHost") }}
              imagePullPolicy: {{ .root.Values.images.pullPolicy }}
              args: ["bun", "run", "apps/control-host/src/cli/{{ .name }}.ts"]
              env:
                {{- include "ap.releaseVersionEnv" (dict "root" .root "name" "controlHost") | nindent 16 }}
                {{- include "ap.appDatabaseEnv" .root | nindent 16 }}
                - name: LOG_FORMAT
                  value: {{ .root.Values.config.logFormat | quote }}
                - name: LOG_LEVEL
                  value: {{ .root.Values.config.logLevel | quote }}
                {{- include "ap.checkpointEnv" .root | nindent 16 }}
              resources:
                {{- toYaml .values.resources | nindent 16 }}
              securityContext:
                {{- include "ap.containerSecurityContext" .root | nindent 16 }}
              volumeMounts:
                {{- include "ap.tmpMount" .root | nindent 16 }}
          volumes:
            {{- include "ap.tmpVolume" .root | nindent 12 }}
          {{- with .values.nodeSelector }}
          nodeSelector:
            {{- toYaml . | nindent 12 }}
          {{- end }}
          {{- with .values.tolerations }}
          tolerations:
            {{- toYaml . | nindent 12 }}
          {{- end }}
{{- end }}
