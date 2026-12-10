import { useState } from "react";
import { toast } from "sonner";
import { experimental_copyToClipboard } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
} from "@/components/ui/coarse-pointer-sizing";
import { Icon } from "@/components/ui/icon";
import { LIST_HOVER_TRANSITION } from "@/components/ui/motion";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
  OPTION_MUTED_CLASS_NAME,
  OPTION_TRIGGER_CONTENT_CLASS_NAME,
} from "@/components/ui/option-display";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { CheckoutOwner } from "../contracts";

export function CheckoutOwnerNotice({ owner, onOpen }: { owner: CheckoutOwner; onOpen(): void }) {
  const [open, setOpen] = useState(false);
  const commands = [
    `bb environment archive-threads ${owner.environmentId}`,
    `bb environment delete ${owner.environmentId}`,
  ].join("\n");
  const copyCommands = () => {
    void experimental_copyToClipboard({ text: commands }).then((copied) =>
      copied ? toast.success("Copied the commands") : toast.error("Couldn't copy the commands"),
    );
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) onOpen();
        setOpen(nextOpen);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={open}
          className={cn(LIST_HOVER_TRANSITION, OPTION_BASE_CLASS_NAME, OPTION_INTERACTIVE_CLASS_NAME, OPTION_MUTED_CLASS_NAME)}
        >
          <span className={OPTION_TRIGGER_CONTENT_CLASS_NAME}>
            <Icon name="GitMerge" className={COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS} />
            <span className="min-w-0 truncate">In use by {owner.label}</span>
          </span>
          <Icon name="ChevronDown" className={cn("shrink-0 text-muted-foreground", COARSE_POINTER_COMPACT_ICON_SIZE_CLASS)} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={16}
        mobileTitle="Checkout in use"
        className="p-3 text-xs md:w-96 md:max-w-[min(24rem,calc(100vw-2rem))]"
      >
        <div className="flex flex-col gap-2">
          <p className="font-medium text-foreground">This checkout is in use by {owner.label}</p>
          <p className="text-muted-foreground">
            bb lets one environment type use a project directory. To switch to jj checkout, archive the current
            environment's threads and delete it:
          </p>
          <div className="flex items-start gap-1 rounded-md bg-muted p-2">
            <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-foreground">{commands}</pre>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 px-2 text-xs"
              aria-label="Copy the commands"
              onClick={copyCommands}
            >
              <Icon name="Copy" className="size-3.5" aria-hidden="true" />
              Copy
            </Button>
          </div>
          <p className="text-muted-foreground">Or pick jj workspace, which runs in its own directory.</p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
