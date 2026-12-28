import type { UploadTransport } from "@werft-ai/client";

/** An upload that tells how much of the file is sent, which `fetch` does not. */
export const xhrUpload: UploadTransport = (
  request,
  file,
  { onProgress, signal },
) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(request.method, request.url);
    request.headers.forEach((value, name) => {
      xhr.setRequestHeader(name, value);
    });
    xhr.upload.onprogress = ({ lengthComputable, loaded, total }) => {
      if (lengthComputable && total > 0) onProgress?.(loaded / total);
    };
    xhr.onload = () => {
      const headers = new Headers();
      for (const name of ["retry-after", "x-request-id"]) {
        const value = xhr.getResponseHeader(name);
        if (value !== null) headers.set(name, value);
      }
      resolve(
        new Response(xhr.responseText || null, { status: xhr.status, headers }),
      );
    };
    xhr.onerror = () => reject(new Error("The upload was cut off"));
    xhr.onabort = () => reject(new Error("The upload was called off"));
    if (signal?.aborted) return xhr.onabort(new ProgressEvent("abort"));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(file);
  });
