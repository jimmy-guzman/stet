import { NativeImage } from "@opentui/core";
import type { MouseEvent, ResourceContext } from "@opentui/core";
import { useRenderer } from "@opentui/solid";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import type { ImageMeta } from "@/file/image-meta";
import type { BinaryDiff, SideMeta } from "@/git/file-patch";
import { state } from "@/state";
import { theme } from "@/theme/context";
import { formatBytes } from "@/utils/format-bytes";

import { ActionText } from "./action-text";
import { FileIcon } from "./file-icon";

const dimensions = (image: ImageMeta | undefined) =>
  image !== undefined && image.width > 0 && image.height > 0
    ? `${image.width}x${image.height}`
    : undefined;

const summary = (side: SideMeta) =>
  [dimensions(side.image), side.bytes > 0 ? formatBytes(side.bytes) : undefined]
    .filter((part) => part !== undefined)
    .join(" · ");

const typeLabel = (side: SideMeta | undefined) =>
  side?.image === undefined ? "Binary file" : `${side.image.format} image`;

/**
 * The image's pixels, or nothing when they cannot be drawn: a format OpenTUI has no decoder for
 * (BMP), or a corrupt file. OpenTUI decodes pixels lazily, so a corrupt file loads cleanly and then
 * fails every frame it is drawn in, blanking the whole screen; reading them here (`raw`) is what
 * confines a failure to the preview.
 */
const decodeImage = (data: Uint8Array, owner: ResourceContext) => {
  try {
    const image = NativeImage.decode(data, { owner });

    try {
      image.raw();

      return [image];
    } catch {
      image.dispose();

      return [];
    }
  } catch {
    return [];
  }
};

/**
 * One terminal cell's size in pixels, or `undefined` while the terminal has not reported its pixel
 * size (or never will, as under the block fallback). The answer arrives asynchronously after
 * startup and after every resize, with a render but no event of its own, so it is read per frame.
 */
const useCellPixels = () => {
  const renderer = useRenderer();

  const read = () => {
    const { resolution, terminalHeight, terminalWidth } = renderer;

    return resolution === null || terminalWidth <= 0 || terminalHeight <= 0
      ? undefined
      : {
          height: resolution.height / terminalHeight,
          width: resolution.width / terminalWidth,
        };
  };

  const [cell, setCell] = createSignal(read(), {
    equals: (a, b) => a?.width === b?.width && a?.height === b?.height,
  });

  // A resize clears the resolution until the terminal answers again, so the last answer holds
  // meanwhile; dropping it would grow every image to the pane for those frames.
  const onFrame = () => {
    setCell((previous) => read() ?? previous);
  };

  renderer.on("frame", onFrame);
  onCleanup(() => {
    renderer.off("frame", onFrame);
  });

  return cell;
};

/**
 * Shows an image's pixels above its metadata, and only the metadata for any other binary, never a
 * blank pane. A changed image shows its old side left of its new one, the order the delta line
 * reads. An image is never drawn past its own pixel size, since a 16px icon scaled to fill the pane
 * shows nothing but its blur; without a pixel size to measure against, it fits the pane.
 * Reserves the viewer height and uses width-stable ASCII for dimensions and deltas.
 */
export const BinaryPreview = (props: {
  path: string;
  height: number;
  single?: SideMeta;
  diff?: BinaryDiff;
  onMouseDown?: (event: MouseEvent) => void;
}) => {
  const renderer = useRenderer();
  const cell = useCellPixels();

  // Any git model change (another file's edit, a branch move) and any theme change commits a fresh
  // snapshot of the same file, so the bytes are compared rather than the objects: an unchanged image
  // keeps its decode and its renderable.
  const sideData = createMemo(
    () =>
      (props.single
        ? [props.single]
        : [props.diff?.oldSide, props.diff?.newSide]
      ).flatMap((side) => (side === undefined ? [] : [side.data])),
    [],
    // Strict, or `[bytes, undefined]` would equal `[bytes]`.
    { equals: (a, b) => Bun.deepEquals(a, b, true) }
  );

  // Decoded into the renderer's own context, so drawing needs no copy. The renderable retains what
  // it draws, so these references are stet's alone to release.
  const drawn = createMemo(() => {
    const sides = sideData();

    const images = sides.flatMap((data) =>
      data === undefined
        ? []
        : decodeImage(data, renderer.nativeScene.resourceContext)
    );

    onCleanup(() => {
      for (const image of images) {
        image.dispose();
      }
    });

    // One side drawn alone would read as the file's only version.
    return images.length === sides.length ? images : [];
  });

  const naturalCells = (image: NativeImage, axis: "height" | "width") => {
    const size = cell()?.[axis];

    return size === undefined
      ? undefined
      : Math.max(1, Math.ceil(image[axis] / size));
  };

  // An oversized side carries only its size, so the type comes from a side whose header was read.
  const labelSide = () =>
    props.single ??
    [props.diff?.newSide, props.diff?.oldSide].find(
      (side) => side?.image !== undefined
    );

  const detail = () => {
    if (props.single !== undefined) {
      return summary(props.single);
    }

    const oldSide = props.diff?.oldSide;
    const newSide = props.diff?.newSide;

    if (oldSide !== undefined && newSide !== undefined) {
      return `${summary(oldSide)}  ->  ${summary(newSide)}`;
    }

    if (newSide !== undefined) {
      return `added · ${summary(newSide)}`;
    }

    if (oldSide !== undefined) {
      return `deleted · ${summary(oldSide)}`;
    }

    return "";
  };

  return (
    <box
      height={props.height}
      flexDirection="column"
      justifyContent="center"
      alignItems="center"
      onMouseDown={props.onMouseDown}
    >
      <Show when={drawn().length > 0}>
        <box flexGrow={1} width="100%" flexDirection="row">
          <For each={drawn()}>
            {(image) => (
              <box
                flexGrow={1}
                flexBasis={0}
                paddingX={1}
                alignItems="center"
                justifyContent="center"
              >
                <image
                  source={image}
                  width="100%"
                  height="100%"
                  maxWidth={naturalCells(image, "width")}
                  maxHeight={naturalCells(image, "height")}
                />
              </box>
            )}
          </For>
        </box>
      </Show>
      <box flexDirection="row">
        <FileIcon path={props.path} />
        <text fg={theme.colors.text.secondary}>{typeLabel(labelSide())}</text>
      </box>
      <Show when={detail() !== ""}>
        <text fg={theme.colors.text.muted}>{detail()}</text>
      </Show>
      {/* The way out is the hint itself: a click opens the file as `O` does. */}
      <ActionText
        label={
          drawn().length > 0
            ? "O to open externally"
            : "can't preview here · O to open externally"
        }
        fg={theme.colors.text.faint}
        wraps
        onPress={() => {
          state.openExternally(props.path);
        }}
      />
    </box>
  );
};
