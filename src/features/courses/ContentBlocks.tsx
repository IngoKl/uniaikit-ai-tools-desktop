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
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CourseCalloutBlock,
  CourseCaptionTrack,
  CourseChoiceBlock,
  CourseFlashcardsBlock,
  CourseImageBlock,
  CourseTextBlock,
  CourseVideoBlock,
} from "@/api/types";
import { MarkdownView } from "@/components/MarkdownView";
import { useFlashcardsEnabled } from "@/features/flashcards/flashcards";
import { BlockFrame, type BlockProps, BrowserBlock, OpenInBrowser } from "./BlockFrame";
import { type CalloutTone, calloutTone } from "./courseBlocks";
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

export function TextBlock({ block, mark }: BlockProps<CourseTextBlock>) {
  return (
    <BlockFrame block={block} mark={mark}>
      <MarkdownView markdown={block.data.markdown ?? ""} />
    </BlockFrame>
  );
}

const TONE_INTENT: Record<CalloutTone, "info" | "success" | "warning"> = {
  info: "info",
  tip: "success",
  warning: "warning",
  important: "warning",
};

export function CalloutBlock({ block, mark }: BlockProps<CourseCalloutBlock>) {
  const { t } = useTranslation();
  const tone = calloutTone(block.data.tone);
  const title = block.data.title ? block.data.title : t(`courses.tone.${tone}`);
  return (
    <BlockFrame block={block} mark={mark}>
      <MessageBar intent={TONE_INTENT[tone]} layout="multiline">
        <MessageBarBody>
          <MessageBarTitle>{title}</MessageBarTitle>
          <MarkdownView markdown={block.data.markdown ?? ""} />
        </MessageBarBody>
      </MessageBar>
    </BlockFrame>
  );
}

export function ImageBlock({ block, courseId, mark }: BlockProps<CourseImageBlock>) {
  const styles = useStyles();
  const { t } = useTranslation();
  const image = block.data;
  const media = useCourseMediaUrl(courseId, block.media_url);
  return (
    <BlockFrame block={block} mark={mark}>
      <figure className={styles.figure}>
        {media.url !== null ? (
          <img
            className={styles.image}
            src={media.url}
            alt={image.decorative === true ? "" : (image.alt ?? "")}
          />
        ) : media.failed ? (
          <Body1 className={styles.muted}>{t("courses.imageFailed")}</Body1>
        ) : (
          <Spinner size="tiny" label={t("courses.imageLoading")} />
        )}
        {image.caption !== undefined && image.caption !== "" && (
          <figcaption>
            <Caption1 className={styles.muted}>{image.caption}</Caption1>
          </figcaption>
        )}
      </figure>
    </BlockFrame>
  );
}

/** The language of a track: an author who set none gets `de`, as the web player labels it. */
const DEFAULT_CAPTION_LANGUAGE = "de";

/**
 * One WebVTT file of a video's captions, fetched through the platform client
 * like every other file of the course and handed to the `<video>` as an
 * object URL. A file that does not load leaves no track; the video plays on.
 */
function CaptionTrack({ courseId, track }: { courseId: string; track: CourseCaptionTrack }) {
  const media = useCourseMediaUrl(courseId, track.media_url);
  if (media.url === null) return null;
  const language = track.language.trim() !== "" ? track.language : DEFAULT_CAPTION_LANGUAGE;
  return (
    <track
      kind="captions"
      src={media.url}
      srcLang={language}
      label={track.label.trim() !== "" ? track.label : language}
    />
  );
}

/**
 * A video of the course's own: loaded when the person asks, because the file
 * comes whole through the platform client. One from another site opens in the
 * browser; the app embeds no page. Its captions load with it.
 */
export function VideoBlock({ block, courseId, webUrl, mark }: BlockProps<CourseVideoBlock>) {
  const styles = useStyles();
  const { t } = useTranslation();
  const video = block.data;
  const title = video.title ?? "";
  const [asked, setAsked] = useState(false);
  const media = useCourseMediaUrl(courseId, block.media_url, asked);
  const hasFile = block.media_url !== null && block.media_url !== undefined;
  return (
    <BlockFrame block={block} mark={mark}>
      {hasFile ? (
        media.url !== null ? (
          // biome-ignore lint/a11y/useMediaCaption: the tracks are `CaptionTrack`s, one per file the author attached; a video without any has its transcript below
          <video
            className={styles.video}
            controls
            src={media.url}
            aria-label={title !== "" ? title : block.label}
          >
            {video.caption_tracks.map((track) => (
              <CaptionTrack key={track.id} courseId={courseId} track={track} />
            ))}
          </video>
        ) : asked && !media.failed ? (
          <Spinner size="tiny" label={t("courses.videoLoading")} />
        ) : (
          <>
            {media.failed && <Body1 className={styles.muted}>{t("courses.videoFailed")}</Body1>}
            <span>
              <Button appearance="secondary" onClick={() => setAsked(true)}>
                {title !== "" ? t("courses.videoLoadTitled", { title }) : t("courses.videoLoad")}
              </Button>
            </span>
          </>
        )
      ) : (
        <span>
          <OpenInBrowser
            url={video.url !== undefined && video.url !== "" ? video.url : webUrl}
            label={t("courses.videoOpen")}
          />
        </span>
      )}
      {video.transcript !== undefined && video.transcript !== "" && (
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
}: BlockProps<CourseChoiceBlock> & {
  pick: string | undefined;
  onPick: (optionId: string) => void;
}) {
  const { block, mark, reviewing } = props;
  const styles = useStyles();
  const choice = block.data;
  const promptId = useId();
  const descriptionPrefix = useId();
  // Nothing to pick from: the person goes on in the browser.
  if (choice.options.length === 0) return <BrowserBlock {...props} />;
  return (
    <BlockFrame block={block} mark={mark}>
      {choice.prompt !== "" && (
        <div id={promptId}>
          <MarkdownView markdown={choice.prompt} />
        </div>
      )}
      <RadioGroup
        value={pick ?? ""}
        disabled={reviewing}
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

/**
 * A deck of flashcards the course hands out. The block itself is
 * `supported: false` on the wire; the deck opens in the app, in the
 * flashcards view, by its `deck_key` (the `deck_id` of those operations).
 * With no key (the person may not open the deck) or with flashcards off on
 * this platform, the step opens in the browser as for any block the app does
 * not show.
 */
export function FlashcardsBlock(props: BlockProps<CourseFlashcardsBlock>) {
  const { block, mark } = props;
  const { t } = useTranslation();
  const styles = useStyles();
  const navigate = useNavigate();
  const enabled = useFlashcardsEnabled();
  const deck = block.data;
  if (deck.deck_key === "" || !enabled) return <BrowserBlock {...props} />;
  return (
    <BlockFrame block={block} mark={mark}>
      <Body1>{deck.title}</Body1>
      <Caption1 className={styles.muted}>
        {[
          t("flashcards.cards", { count: deck.card_count }),
          deck.required_cards > 0
            ? t("courses.flashcards.required", { count: deck.required_cards })
            : null,
        ]
          .filter((part) => part !== null)
          .join(" · ")}
      </Caption1>
      <span>
        <Button
          appearance="secondary"
          aria-label={t("courses.flashcards.openDeck", { title: deck.title })}
          onClick={() => void navigate({ to: "/karteikarten", search: { deck: deck.deck_key } })}
        >
          {t("courses.flashcards.open")}
        </Button>
      </span>
    </BlockFrame>
  );
}
