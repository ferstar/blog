---
title: "Losslessly Carrying a Long-Served Arch System to New Hardware with btrfs send/receive"
slug: "btrfs-send-receive-system-migration"
date: "2026-09-28T11:00:00+08:00"
tags: ["Linux", "Btrfs", "Arch", "Migration"]
description: "Dreading a reinstall just because you swapped disks or machines? This post documents the complete workflow of online-migrating an Arch system with read-only btrfs snapshots plus send/receive: the four UUID touchpoints, boot rebuild, and the hardware-difference checklist you need for a true cross-machine move."
---

> I am not a native English speaker; this article was translated by AI.

I have an Arch system that has followed me since my ThinkPad days. Years of accumulated package lists, zsh setup, and dotfiles make a reinstall a genuinely painful prospect. In 2023 I did two full system migrations: one disk swap on the same machine, one from a SATA drive to NVMe. Both used the same approach: **btrfs read-only snapshots plus send/receive**. This post lays out the exact sequence I used, along with what to watch out for when moving to genuinely different hardware.

## Why not rsync

rsync moves files, but it cannot carry three things that matter on btrfs:

- Subvolume structure. My layout splits root, home, and caches across five sibling subvolumes (`@`, `@home`, `@var@cache`, `@var@log`, `@var@lib@docker`). After rsync they become plain directories; the subvolume boundaries are gone.
- Data verification. Every btrfs block has a checksum. send/receive streams filesystem instructions, but you should still check that every subvolume arrived and spot-check important files.
- Compression. My drives are mounted with `compress-force=zstd`. A regular send does not transmit compressed blocks directly. Use `--compressed-data` to skip decompression and recompression when the receiver supports writing compressed data directly.

And since snapshots are copy-on-write, taking a read-only snapshot is near-instant while the system keeps running — that is what makes this an online migration.

## Clean the junk before snapshotting

The snapshot ships the whole subvolume — garbage carried over is still garbage, only slower to send and more crowded on the target. Before snapshotting, it is worth walking through:

- Package caches: `pacman -Sc`, plus the AUR helper's build cache (e.g. `~/.cache/yay` — usually the biggest offender)
- Orphaned packages: `pacman -Rns $(pacman -Qtdq)`
- System journals: `journalctl --vacuum-size=100M`
- User caches (browser caches under `~/.cache` and the like) and the trash

Clean first, then snapshot — the transferred volume drops noticeably. The gig-plus of AUR build cache I cleaned out last time would otherwise have been shipped along for free.

## The complete sequence

{{< mermaid >}}
flowchart LR
    A[Mount source/target] --> B[RO snapshot per subvolume]
    B --> C[send piped to receive]
    C --> D[Promote snapshots to writable subvolumes]
    D --> E[Replace UUIDs: fstab/timeshift/grub]
    E --> F[Mount ESP, register boot entry]
    F --> G[sync, unmount, reboot into new disk]
{{< /mermaid >}}

One set of mount options used throughout:

```
compress-force=zstd,noatime,ssd,space_cache=v2
```

### 1. Mount source and target

```bash
sudo mkdir -p /tmp/src /tmp/dst
sudo mount -t btrfs -o compress-force=zstd,subvolid=5,noatime,ssd,space_cache=v2 /dev/sda2 /tmp/src
sudo mount -t btrfs -o compress-force=zstd,subvolid=5,noatime,ssd,space_cache=v2 /dev/nvme0n1p4 /tmp/dst
```

Mount both filesystems at their top level with `subvolid=5` so all five sibling subvolumes are visible. Substitute your own device names.

### 2. Take a read-only snapshot of every subvolume

send only accepts read-only snapshots:

```bash
(
  set -e
  for subvol in @ @home @var@log @var@cache @var@lib@docker; do
    sudo btrfs subvolume snapshot -r "/tmp/src/$subvol" "/tmp/src/${subvol}_ro"
  done
)
```

### 3. Send each one

```bash
(
  set -e -o pipefail
  for subvol in @ @home @var@log @var@cache @var@lib@docker; do
    sudo btrfs send "/tmp/src/${subvol}_ro" | sudo btrfs receive /tmp/dst
  done
)
```

After all transfers finish, run `sudo btrfs subvolume list /tmp/dst` to check that all five `_ro` subvolumes arrived. Spot-check home files and dotfiles in `/tmp/dst/@home_ro`. If any step reports an error, fix it before continuing.

### 4. Promote the snapshots

On the target disk, take a writable snapshot of each received subvolume. For example, restore `@home_ro` as `@home`. Keep the `_ro` copies until you have booted from the new disk and checked your data:

```bash
(
  set -e
  for subvol in @ @home @var@log @var@cache @var@lib@docker; do
    sudo btrfs subvolume snapshot "/tmp/dst/${subvol}_ro" "/tmp/dst/$subvol"
  done
)
```

### 5. Replace UUIDs

The most error-prone part of the whole flow. The new partition has a new UUID; look it up with `blkid`, then sed-replace the old one everywhere. There are four places to touch:

```
etc/fstab                     # mount table
etc/timeshift/timeshift.json  # snapshot tool
boot/grub/grub.cfg            # boot config
boot/grub/grub-btrfs.cfg      # btrfs snapshot boot menu
```

### 6. Handle the ESP and boot entry

Mount the target drive’s EFI System Partition (ESP), check which device is mounted, then check the EFI file used in the example. Substitute the device and file path for your setup.

```bash
sudo mount /dev/nvme0n1p1 /tmp/dst/@/boot/efi
findmnt -no SOURCE,FSTYPE --mountpoint /tmp/dst/@/boot/efi
sudo test -f /tmp/dst/@/boot/efi/EFI/BOOT/BOOTX64.EFI
```

Register the entry only after both checks pass. `efibootmgr -c` writes a firmware boot entry; it does not copy or install a loader. If the ESP is new, first install or restore a loader that can boot the migrated system and matches the target machine’s Secure Boot setup. Then register the actual EFI file path.

```bash
sudo efibootmgr -c -d /dev/nvme0n1 -p 1 -L "Arch" -l '\efi\boot\bootx64.efi'
```

### 7. Wrap up and switch over

```bash
sync
sudo umount /tmp/dst/@/boot/efi
sudo umount /tmp/dst
reboot
```

After rebooting, check:

```bash
sudo efibootmgr -v
findmnt -no SOURCE,UUID /
findmnt -no SOURCE,UUID --mountpoint /boot/efi
```

Compare the UUID for `/` with the target Btrfs UUID from step 5, and make sure `/boot/efi` is mounted from the target ESP. With the old drive still connected, firmware can fall back to it. Keep the old drive and snapshots until you have confirmed the new root and checked your data.

## Online migration costs and boundaries

The migration requires no downtime. The snapshot is instant; the system keeps running normally no matter how long send/receive takes; the fstab and grub edits happen on copies that live on the target disk, unrelated to the running system. The only interruption is the final reboot into the new disk — and booting from a swapped disk requires a reboot anyway, so that is not really a migration cost.

A few writes that land on the old disk after the snapshot (fresh logs and the like) are intentionally left behind. For a home machine that loss is irrelevant, so I did not bother with incremental send (`send -p`) to bridge the gap. Only when migrating a database that cannot stop would you need the two-phase approach: full send first, then one incremental pass right before cutover.

## Moving to genuinely different hardware

Both migrations above were disk swaps on the same machine, which skips the hardest part: hardware differences. The [ArchWiki migration guide](https://wiki.archlinux.org/title/Migrate_installation_to_new_hardware) says this well; when switching machines, walk through:

- CPU vendor change (Intel ↔ AMD): swap the microcode package (`intel-ucode` / `amd-ucode`)
- GPU vendor change: swap the graphics driver
- Boot mode differences: the target machine's UEFI setup may differ (CSM off, Secure Boot state); if you need a new ESP, install a loader on it before registering the boot entry

Two improvements I plan to make next time:

1. Regenerate fstab and grub config instead of hand-sedding them. Use `genfstab -U /mnt` for the mount table, and run `grub-mkconfig -o /boot/grub/grub.cfg` in a chroot on the target. A hand-edited grub.cfg always risks being overwritten by a future grub upgrade.
2. Use `btrfs send --proto 2 --compressed-data` (needs btrfs-progs 6.0+ and kernel 6.0+; any current Arch qualifies). It transfers zstd-compressed blocks directly without a decompress-recompress round trip, which saves real time on cross-machine transfers.

One more trap worth writing down: btrfs snapshots are not recursive. A nested subvolume appears as an empty directory inside a snapshot. My five subvolumes are all siblings at the top level so this never bites me, but if I ever nest a subvolume inside `@home`, it needs separate handling before send.
