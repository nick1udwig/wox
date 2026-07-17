import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { del, get, set } from "idb-keyval";
import { Check, ExternalLink, Paperclip, Send, WifiOff, X } from "lucide-react";
import twitterText from "twitter-text";
import type { MediaKind, MutationResult, Session, XPost } from "@wox/contracts";
import { Button } from "@wox/ui";
import { useOnline } from "../hooks/useOnline";
import { api, ApiError, uploadMedia } from "../lib/api";
import { useToast } from "./Toast";
import { ConfirmDialog } from "./ConfirmDialog";
import { PostCard } from "./PostCard";

interface Confirmation {
  title: string;
  description: string;
}

interface Attachment {
  id: string;
  file: File;
  previewUrl: string;
  kind: MediaKind;
  mimeType: string;
}

interface StoredDraft {
  version: 1;
  text: string;
  files: File[];
}

interface PendingRequest {
  signature: string;
  id: string;
  uploadedIds: string[];
}

const mebibyte = 1024 * 1024;
const supportedTypes: Record<string, { kind: MediaKind; maximumBytes: number }> = {
  "image/jpeg": { kind: "image", maximumBytes: 5 * mebibyte },
  "image/png": { kind: "image", maximumBytes: 5 * mebibyte },
  "image/webp": { kind: "image", maximumBytes: 5 * mebibyte },
  "image/gif": { kind: "gif", maximumBytes: 15 * mebibyte },
  "video/mp4": { kind: "video", maximumBytes: 512 * mebibyte },
  "video/webm": { kind: "video", maximumBytes: 512 * mebibyte },
  "video/quicktime": { kind: "video", maximumBytes: 512 * mebibyte },
};

export function Composer({
  draftKey,
  placeholder = "What do you want to say?",
  label = "Post text",
  submitLabel = "Post",
  compact = false,
  costWarnings = false,
  disabled = false,
  disabledReason,
  autoFocus = false,
  onSend,
  onSent,
}: {
  draftKey: string;
  placeholder?: string;
  label?: string;
  submitLabel?: string;
  compact?: boolean;
  costWarnings?: boolean | undefined;
  disabled?: boolean | undefined;
  disabledReason?: string | undefined;
  autoFocus?: boolean;
  onSend(text: string, clientRequestId: string, mediaUploadIds: string[]): Promise<MutationResult>;
  onSent?(post: XPost): void;
}) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [sentAttachments, setSentAttachments] = useState<Attachment[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendingLabel, setSendingLabel] = useState("Sending…");
  const [result, setResult] = useState<XPost | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [lastSubmission, setLastSubmission] = useState<{ signature: string; at: number } | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const objectUrls = useRef(new Set<string>());
  const pendingRequest = useRef<PendingRequest | null>(null);
  const draftWarningShown = useRef(false);
  const online = useOnline();
  const toast = useToast();
  const session = useQuery({
    queryKey: ["session"],
    queryFn: () => api<Session>("/api/session"),
    staleTime: 30_000,
  });
  const parsed = useMemo(() => twitterText.parseTweet(text), [text]);
  const hasVisibleText = text.trim().length > 0;
  const valid = attachments.length > 0 ? (!hasVisibleText || parsed.valid) : parsed.valid && hasVisibleText;
  const mediaUploadAuthorized = Boolean(session.data?.mediaUploadAuthorized);
  const readyToSend = valid && (attachments.length === 0 || mediaUploadAuthorized);
  const attachmentSignature = attachments
    .map(({ file, mimeType }) => `${file.name}:${file.size}:${file.lastModified}:${mimeType}`)
    .join("|");
  const submissionSignature = `${text}\u0000${attachmentSignature}`;

  const makeAttachment = (file: File): Attachment | null => {
    const mimeType = normalizeMimeType(file);
    const specification = supportedTypes[mimeType];
    if (!specification) return null;
    const previewUrl = URL.createObjectURL(file);
    objectUrls.current.add(previewUrl);
    return { id: crypto.randomUUID(), file, previewUrl, kind: specification.kind, mimeType };
  };

  const revokeAttachment = (attachment: Attachment) => {
    URL.revokeObjectURL(attachment.previewUrl);
    objectUrls.current.delete(attachment.previewUrl);
  };

  useEffect(() => {
    let active = true;
    setHydrated(false);
    setText("");
    setAttachments((current) => {
      current.forEach(revokeAttachment);
      return [];
    });
    void get<unknown>(`wox:draft:${draftKey}`)
      .then((draft) => {
        if (!active || !draft) return;
        if (typeof draft === "string") {
          setText(draft);
          return;
        }
        const stored = draft as Partial<StoredDraft>;
        if (typeof stored.text === "string") setText(stored.text);
        const restored = Array.isArray(stored.files)
          ? stored.files.filter((file): file is File => file instanceof File).map(makeAttachment).filter((item): item is Attachment => item !== null)
          : [];
        setAttachments(restored);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setHydrated(true);
      });
    return () => {
      active = false;
    };
  }, [draftKey]);

  useEffect(() => {
    if (!hydrated) return;
    const timer = window.setTimeout(() => {
      const operation = text || attachments.length
        ? set(`wox:draft:${draftKey}`, { version: 1, text, files: attachments.map((item) => item.file) } satisfies StoredDraft)
        : del(`wox:draft:${draftKey}`);
      void operation
        .then(() => { draftWarningShown.current = false; })
        .catch(() => {
          if (!draftWarningShown.current) {
            draftWarningShown.current = true;
            toast.show("This browser could not persist the attachment, but it remains available until you close this page.", "error");
          }
        });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [attachments, draftKey, hydrated, text, toast]);

  useEffect(() => {
    if (autoFocus) textarea.current?.focus();
  }, [autoFocus]);

  useEffect(() => () => {
    for (const url of objectUrls.current) URL.revokeObjectURL(url);
    objectUrls.current.clear();
  }, []);

  const requestSend = (event: FormEvent) => {
    event.preventDefault();
    if (!readyToSend || sending || disabled || !online) return;
    if (lastSubmission && lastSubmission.signature === submissionSignature && Date.now() - lastSubmission.at < 5 * 60_000) {
      setConfirmation({
        title: "Post the same content again?",
        description: "This exactly matches something you submitted in the last five minutes.",
      });
      return;
    }
    if (costWarnings && /https?:\/\//i.test(text)) {
      setConfirmation({
        title: "This post contains a URL",
        description: "X may price URL-bearing posts differently. Check your Developer Console for the current amount.",
      });
      return;
    }
    void send();
  };

  const send = async () => {
    setConfirmation(null);
    setSending(true);
    let mutationStarted = false;
    try {
      const submittedText = text;
      const submittedAttachments = attachments;
      const operation = pendingRequest.current?.signature === submissionSignature
        ? pendingRequest.current
        : { signature: submissionSignature, id: crypto.randomUUID(), uploadedIds: [] };
      pendingRequest.current = operation;

      for (let index = operation.uploadedIds.length; index < submittedAttachments.length; index += 1) {
        setSendingLabel(`Uploading ${index + 1} of ${submittedAttachments.length}…`);
        const attachment = submittedAttachments[index]!;
        const uploaded = await uploadMedia(attachment.file, attachment.mimeType);
        operation.uploadedIds.push(uploaded.id);
      }
      setSendingLabel("Posting…");
      mutationStarted = true;
      const response = await onSend(submittedText, operation.id, operation.uploadedIds);
      pendingRequest.current = null;
      setLastSubmission({ signature: submissionSignature, at: Date.now() });
      setText("");
      setAttachments([]);
      if (compact) submittedAttachments.forEach(revokeAttachment);
      else setSentAttachments(submittedAttachments);
      setResult(response.post);
      await del(`wox:draft:${draftKey}`).catch(() => undefined);
      onSent?.(response.post);
      toast.show(response.replayed ? "Earlier successful post restored." : "Posted to X.");
    } catch (error) {
      if (mutationStarted && error instanceof ApiError && error.status !== 409 && pendingRequest.current) {
        pendingRequest.current = { ...pendingRequest.current, id: crypto.randomUUID() };
        if (error.status === 400 && /attachment.*expired|upload them again/i.test(error.message)) {
          pendingRequest.current.uploadedIds = [];
        }
      }
      toast.show(error instanceof Error ? error.message : "Posting failed.", "error");
    } finally {
      setSending(false);
      setSendingLabel("Sending…");
    }
  };

  const addFiles = (files: File[]): boolean => {
    if (files.length === 0) return false;
    const next = files.map((file) => ({ file, mimeType: normalizeMimeType(file) }));
    const unsupported = next.find((item) => !supportedTypes[item.mimeType]);
    if (unsupported) {
      toast.show(`${unsupported.file.name} is not a supported JPG, PNG, WebP, GIF, MP4, WebM, or QuickTime file.`, "error");
      return false;
    }
    const tooLarge = next.find((item) => item.file.size > supportedTypes[item.mimeType]!.maximumBytes || item.file.size === 0);
    if (tooLarge) {
      const maximum = supportedTypes[tooLarge.mimeType]!.maximumBytes / mebibyte;
      toast.show(`${tooLarge.file.name} must be larger than 0 bytes and no more than ${maximum} MB.`, "error");
      return false;
    }
    const kinds = [...attachments.map((item) => item.kind), ...next.map((item) => supportedTypes[item.mimeType]!.kind)];
    if (kinds.length > 4 || (kinds.some((kind) => kind !== "image") && kinds.length > 1)) {
      toast.show("Attach either up to four images, one GIF, or one video.", "error");
      return false;
    }
    const created = files.map(makeAttachment).filter((item): item is Attachment => item !== null);
    setAttachments((current) => [...current, ...created]);
    setResult(null);
    return created.length > 0;
  };

  const selectFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    addFiles(files);
  };

  const pasteImages = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const itemFiles = [...event.clipboardData.items]
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    const files = itemFiles.length > 0
      ? itemFiles
      : [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
    if (files.length === 0) return;

    event.preventDefault();
    if (!mediaUploadAuthorized) {
      toast.show("Reconnect X in Settings to authorize image attachments.", "error");
      return;
    }
    const namedFiles = files.map((file, index) => nameClipboardImage(file, index));
    if (addFiles(namedFiles)) {
      toast.show(namedFiles.length === 1 ? "Image attached from clipboard." : `${namedFiles.length} images attached from clipboard.`);
    }
  };

  const removeAttachment = (id: string) => {
    setAttachments((current) => current.filter((attachment) => {
      if (attachment.id !== id) return true;
      revokeAttachment(attachment);
      return false;
    }));
  };

  const writeAnother = () => {
    sentAttachments.forEach(revokeAttachment);
    setSentAttachments([]);
    setResult(null);
    textarea.current?.focus();
  };

  if (result && !compact) {
    return (
      <section className="post-success" aria-live="polite">
        <div className="success-heading"><span><Check aria-hidden="true" /></span><div><p className="eyebrow">Sent</p><h2>Your post is live.</h2></div></div>
        <PostCard post={sentAttachments.length ? { ...result, media: [] } : result} actions={<a className="text-action" href={result.url} target="_blank" rel="noreferrer">View on X <ExternalLink size={15} /></a>} />
        {sentAttachments.length ? <AttachmentGrid attachments={sentAttachments} /> : null}
        <Button variant="secondary" onClick={writeAnother}>Write another</Button>
      </section>
    );
  }

  const mediaAuthorizationMissing = Boolean(session.data?.connectedAccount) && !mediaUploadAuthorized;
  return (
    <>
      <form className={`composer ${compact ? "composer--compact" : ""} ${attachments.length ? "composer--has-attachments" : ""}`.trim()} onSubmit={requestSend}>
        <label className="sr-only" htmlFor={`composer-${draftKey}`}>{label}</label>
        <textarea
          ref={textarea}
          id={`composer-${draftKey}`}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onPaste={pasteImages}
          placeholder={placeholder}
          disabled={disabled || sending}
          rows={compact ? 3 : 8}
          maxLength={25_000}
        />
        {attachments.length ? <AttachmentGrid attachments={attachments} onRemove={removeAttachment} disabled={sending} /> : null}
        {disabledReason ? <p className="composer-disabled-note">{disabledReason}</p> : null}
        {mediaAuthorizationMissing ? <p className="composer-media-note">Reconnect X in Settings once to authorize media attachments.</p> : null}
        <footer className="composer-footer">
          <input
            ref={fileInput}
            className="sr-only"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
            multiple
            onChange={selectFiles}
            tabIndex={-1}
          />
          <Button
            type="button"
            variant="quiet"
            className="attachment-button"
            aria-label="Attach media"
            title={mediaUploadAuthorized ? "Attach files or paste an image into the composer" : "Reconnect X in Settings to authorize media attachments"}
            disabled={disabled || sending || !mediaUploadAuthorized}
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip size={17} aria-hidden="true" /> <span>Media</span>
          </Button>
          <div className={`character-count ${parsed.weightedLength > 280 ? "is-over" : ""}`} aria-live="polite">
            <span>{parsed.weightedLength}</span><span className="count-divider">/</span><span>280</span>
          </div>
          {!online ? <span className="offline-label"><WifiOff size={15} /> Offline — draft saved</span> : null}
          <Button type="submit" disabled={!readyToSend || sending || disabled || !online}>
            {sending ? sendingLabel : submitLabel} <Send size={16} aria-hidden="true" />
          </Button>
        </footer>
      </form>
      {confirmation ? (
        <ConfirmDialog
          title={confirmation.title}
          description={confirmation.description}
          confirmLabel={submitLabel}
          onConfirm={() => void send()}
          onCancel={() => setConfirmation(null)}
        />
      ) : null}
    </>
  );
}

function AttachmentGrid({
  attachments,
  onRemove,
  disabled = false,
}: {
  attachments: Attachment[];
  onRemove?(id: string): void;
  disabled?: boolean;
}) {
  return (
    <div className={`attachment-grid attachment-grid--${attachments.length}`} aria-label="Attached media">
      {attachments.map((attachment) => (
        <figure className="attachment-preview" key={attachment.id}>
          {attachment.kind === "video" ? (
            <video src={attachment.previewUrl} controls preload="metadata" />
          ) : (
            <img src={attachment.previewUrl} alt={attachment.file.name} />
          )}
          <figcaption>{attachment.file.name}</figcaption>
          {onRemove ? (
            <button type="button" aria-label={`Remove ${attachment.file.name}`} onClick={() => onRemove(attachment.id)} disabled={disabled}>
              <X size={16} aria-hidden="true" />
            </button>
          ) : null}
        </figure>
      ))}
    </div>
  );
}

function normalizeMimeType(file: File): string {
  const raw = file.type.toLowerCase();
  if (raw === "image/jpg" || raw === "image/pjpeg") return "image/jpeg";
  if (raw === "video/x-m4v") return "video/mp4";
  if (raw) return raw;
  const extension = file.name.split(".").pop()?.toLowerCase();
  return ({
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
    mp4: "video/mp4",
    m4v: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
  } as Record<string, string>)[extension ?? ""] ?? "application/octet-stream";
}

function nameClipboardImage(file: File, index: number): File {
  if (file.name.trim()) return file;
  const extension = ({
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
  } as Record<string, string>)[file.type.toLowerCase()] ?? "png";
  return new File([file], `pasted-image${index ? `-${index + 1}` : ""}.${extension}`, {
    type: file.type,
    lastModified: Date.now(),
  });
}
