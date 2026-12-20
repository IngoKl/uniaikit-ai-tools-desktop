/**
 * The blocks of a step that only show something or take a pick: text, image,
 * video, callout and the choice of a way. Text is the author's Markdown and
 * renders through `MarkdownView` only; files come through the platform client
 * as object URLs (CSP: `img-src` and `media-src` allow `blob:`).
 */
import {
  Body1,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  makeStyles,
  Radio,
  RadioGroup,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { MarkdownView } from "@/components/MarkdownView";
import { BlockFrame, type BlockProps, BrowserBlock, OpenInBrowser } from "./BlockFrame";
import {
  blockData,
  type CalloutTone,
  parseCallout,
  parseChoice,
  parseImage,
  parseVideo,
} from "./courseBlocks";
import { useCourseMediaUrl } from "./courses";

const useStyles = makeStyles({
  image: {
    maxWidth: "100%",
    maxHeight: "480px",
    objectFit: "contain",
    alignSelf: "flex-start",
    borderRadius: tokens.borderRadiusMedium,
  },
  video: { width: "100%", maxHeight: "480px", borderRadius: tokens.borderRadiusMedium },
  figure: { margin: 0, display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS },
  muted: { color: tokens.colorNeutralForeground3 },
  details: { color: tokens.colorNeutralForeground2 },
  summary: { cursor: "pointer", fontWeight: tokens.fontWeightSemibold },
  option: { display: "flex", flexDirection: "column" },
  description: { color: tokens.colorNeutralForeground3, paddingInlineStart: "28px" },
});

export function TextBlock({ block, mark }: BlockProps) {
  const markdown = String(blockData(block).markdown ?? "");
  return (
    <BlockFrame block={block} mark={mark}>
      <MarkdownView markdown={markdown} />
    </BlockFrame>
  );
}

const TONE_INTENT: Record<CalloutTone, "info" | "success" | "warning"> = {
  info: "info",
  tip: "success",
  warning: "warning",
  important: "warning",
};

export function CalloutBlock({ block, mark }: BlockProps) {
  const { t } = useTranslation();
  const callout = parseCallout(blockData(block));
  const title = callout.title !== "" ? callout.title : t(`courses.tone.${callout.tone}`);
  return (
    <BlockFrame block={block} mark={mark}>
      <MessageBar intent={TONE_INTENT[callout.tone]} layout="multiline">
        <MessageBarBody>
          <MessageBarTitle>{title}</MessageBarTitle>
          <MarkdownView markdown={callout.markdown} />
        </MessageBarBody>
      </MessageBar>
    </BlockFrame>
  );
}

export function ImageBlock({ block, courseId, mark }: BlockProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const image = parseImage(blockData(block));
  const media = useCourseMediaUrl(courseId, block.media_url);
  return (
    <BlockFrame block={block} mark={mark}>
      <figure className={styles.figure}>
        {media.url !== null ? (
          <img className={styles.image} src={media.url} alt={image.decorative ? "" : image.alt} />
        ) : media.failed ? (
          <Body1 className={styles.muted}>{t("courses.imageFailed")}</Body1>
        ) : (
          <Spinner size="tiny" label={t("courses.imageLoading")} />
        )}
        {image.caption !== "" && (
          <figcaption>
            <Caption1 className={styles.muted}>{image.caption}</Caption1>
          </figcaption>
        )}
      </figure>
    </BlockFrame>
  );
}

/**
 * A video of the course's own: loaded when the person asks, because the file
 * comes whole through the platform client. One from another site opens in the
 * browser; the app embeds no page.
 */
export function VideoBlock({ block, courseId, webUrl, mark }: BlockProps) {
  const styles = useStyles();
  const { t } = useTranslation();
  const video = parseVideo(blockData(block));
  const [asked, setAsked] = useState(false);
  const media = useCourseMediaUrl(courseId, block.media_url, asked);
  const hasFile = block.media_url !== null && block.media_url !== undefined;
  return (
    <BlockFrame block={block} mark={mark}>
      {hasFile ? (
        media.url !== null ? (
          // biome-ignore lint/a11y/useMediaCaption: the course's captions are a separate file the contract does not describe; the transcript sits below
          <video
            className={styles.video}
            controls
            src={media.url}
            aria-label={video.title !== "" ? video.title : block.label}
          />
        ) : asked && !media.failed ? (
          <Spinner size="tiny" label={t("courses.videoLoading")} />
        ) : (
          <>
            {media.failed && <Body1 className={styles.muted}>{t("courses.videoFailed")}</Body1>}
            <span>
              <Button appearance="secondary" onClick={() => setAsked(true)}>
                {video.title !== ""
                  ? t("courses.videoLoadTitled", { title: video.title })
                  : t("courses.videoLoad")}
              </Button>
            </span>
          </>
        )
      ) : (
        <span>
          <OpenInBrowser
            url={video.url !== "" ? video.url : webUrl}
            label={t("courses.videoOpen")}
          />
        </span>
      )}
      {video.transcript !== "" && (
        <details className={styles.details}>
          <summary className={styles.summary}>{t("courses.transcript")}</summary>
          <MarkdownView markdown={video.transcript} />
        </details>
      )}
    </BlockFrame>
  );
}

/**
 * The choice of a way: the pick is held by the step and goes with „Weiter“
 * (`advanceCourse`); where it leads is the platform's to decide.
 */
export function ChoiceBlock({
  pick,
  onPick,
  ...props
}: BlockProps & { pick: string | undefined; onPick: (optionId: string) => void }) {
  const { block, mark } = props;
  const styles = useStyles();
  const choice = parseChoice(blockData(block));
  const promptId = useId();
  const descriptionPrefix = useId();
  if (choice === null) return <BrowserBlock {...props} />;
  return (
    <BlockFrame block={block} mark={mark}>
      {choice.prompt !== "" && (
        <div id={promptId}>
          <MarkdownView markdown={choice.prompt} />
        </div>
      )}
      <RadioGroup
        value={pick ?? ""}
        aria-labelledby={choice.prompt !== "" ? promptId : undefined}
        onChange={(_, data) => onPick(data.value)}
      >
        {choice.options.map((option) => (
          <div key={option.id} className={styles.option}>
            <Radio
              value={option.id}
              label={option.label}
              aria-describedby={
                option.description !== "" ? `${descriptionPrefix}-${option.id}` : undefined
              }
            />
            {option.description !== "" && (
              <Caption1 id={`${descriptionPrefix}-${option.id}`} className={styles.description}>
                {option.description}
              </Caption1>
            )}
          </div>
        ))}
      </RadioGroup>
    </BlockFrame>
  );
}
