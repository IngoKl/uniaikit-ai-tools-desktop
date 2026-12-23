/**
 * The pictures of an image run (`RunResult.kind` `image`): each one shown
 * with its own „Als Datei speichern“, then what the run cost. Nothing is
 * written to the PC until the person saves a picture.
 *
 * The picture is downloaded with the person's token and shown from memory
 * (`blob:`), since an `<img>` could not send the token itself.
 */
import { Caption1, makeStyles, Spinner, tokens } from "@fluentui/react-components";
import { ImageRegular } from "@fluentui/react-icons";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ResultFile, RunResult } from "@/api/types";
import { creditCount, formatCredits } from "@/lib/format";
import { useResultFileBytes, useSaveResultFile } from "@/runs/saveResult";
import { SaveButton, SaveStatusMessage, useSaveStatus } from "./SaveResult";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
  },
  picture: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  frame: {
    boxSizing: "border-box",
    alignSelf: "flex-start",
    maxWidth: "100%",
    minWidth: "min(100%, 160px)",
    minHeight: "160px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: tokens.spacingHorizontalS,
    borderRadius: tokens.borderRadiusLarge,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground3,
  },
  image: {
    display: "block",
    maxWidth: "100%",
    maxHeight: "520px",
    objectFit: "contain",
    borderRadius: tokens.borderRadiusMedium,
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
});

/** The picture's bytes as a `blob:` address that lives as long as the view. */
function usePictureUrl(file: ResultFile) {
  const bytesOf = useResultFileBytes();
  const bytes = useQuery({
    queryKey: ["run-picture", file.url],
    queryFn: ({ signal }) => bytesOf(file, signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (bytes.data === undefined || typeof URL.createObjectURL !== "function") return;
    const created = URL.createObjectURL(
      new Blob([bytes.data as BlobPart], { type: file.content_type }),
    );
    setUrl(created);
    return () => {
      URL.revokeObjectURL(created);
      setUrl(null);
    };
  }, [bytes.data, file.content_type]);
  return { url, failed: bytes.isError };
}

function Picture({ file, alt, size }: { file: ResultFile; alt: string; size: "small" | "medium" }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { url, failed } = usePictureUrl(file);
  const savePicture = useSaveResultFile();
  const saving = useSaveStatus(() => savePicture(file));
  return (
    <li className={styles.picture}>
      <div className={styles.frame}>
        {url !== null ? (
          <img className={styles.image} src={url} alt={alt} />
        ) : failed ? (
          <span role="alert">
            <ImageRegular aria-hidden /> {t("result.pictureFailed")}
          </span>
        ) : (
          <Spinner size="small" label={t("result.pictureLoading")} />
        )}
      </div>
      <div className={styles.row}>
        <SaveButton
          size={size}
          saving={saving.status.kind === "saving"}
          onSave={() => void saving.save()}
        />
      </div>
      <SaveStatusMessage status={saving.status} />
    </li>
  );
}

export function PictureResult({
  result,
  credits,
  size = "medium",
}: {
  result: RunResult;
  credits?: string | null | undefined;
  size?: "small" | "medium";
}) {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const alt = result.markdown.trim() || t("result.pictureAlt");
  return (
    <div className={styles.root}>
      <ul className={styles.list} aria-label={t("result.pictures")}>
        {result.files.map((file) => (
          <Picture key={file.id} file={file} alt={alt} size={size} />
        ))}
      </ul>
      {credits != null && (
        <div className={styles.row}>
          <Caption1>
            {t("result.credits", {
              count: creditCount(credits),
              credits: formatCredits(credits, i18n.language),
            })}
          </Caption1>
        </div>
      )}
    </div>
  );
}
