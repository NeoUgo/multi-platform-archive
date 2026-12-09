# Multi-Platform Archive

[简体中文](README.zh-CN.md)

A desktop Chrome extension for saving content from Xianyu (Goofish), WeChat Official Accounts, X, and YouTube to folders you choose. Save text, images, video, and audio together or give each type its own destination.

## What it saves

| Platform | Chrome extension | With the macOS media host |
| --- | --- | --- |
| Xianyu (Goofish) | Listing text, product images, and available MP4 previews on listing detail pages. The collection page supports batch text and image saves for up to 12 loaded listings. | — |
| WeChat Official Accounts | Article text and images, accessible direct video files, and supported public voice clips. | — |
| X | Post or long-form article text, images, and accessible direct MP4 links. | Video or audio from supported public posts. |
| YouTube | Video title, available description, and thumbnail. Expand the description first to capture more text. | MP4 video or M4A audio from supported public videos and Shorts. |

The extension also lets you import local video or audio into the current archive. Browser access and downloadable media availability vary by platform. Use it for content you have permission to save.

## Install the Chrome extension

1. On GitHub, select **Code → Download ZIP** and extract the archive to a folder you can keep. You can also clone the repository.
2. Open `chrome://extensions` in desktop Google Chrome 116 or later on macOS or Windows. Enable **Developer mode**.
3. Select **Load unpacked** and choose the extracted repository's `extension/` folder. Chrome lists it as **多平台素材归档**. You can pin it from the Extensions menu.
4. Open a supported page and click the extension's toolbar icon. Wait for the preview, then select what to save.

[Chrome's unpacked-extension instructions](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## Save to local folders

The interface uses Simplified Chinese. These controls cover the daily workflow.

| Control | Meaning |
| --- | --- |
| 重新读取 | Read the original tab again. Use this after expanding a post or completing a website sign-in. |
| 文案 / 图片 / 视频 / 音频 | Text / images / video / audio. |
| 选择默认文件夹 | Choose a default output folder. |
| 单独选目录 | Give that content type a separate output folder. |
| 导入已有的视频或音频 | Import a video or audio file you already have. |
| 保存所选内容 | Save the selected content. |

Each archive folder is named `Title_Type_YYYY-MM-DD` using the Asia/Shanghai date. Existing archives are kept. Text is saved as TXT and Markdown. A JSON record lists saved files and any missing items. When you select the same destination for multiple types, those types share an archive folder. If Chrome requests permission for a media origin or your destination, read the prompt and approve the specific access you want to grant.

For a Xianyu preview video, wait for the player to load on the listing detail page and select **视频**. Chrome may ask for access to `video.goofish.com` the first time. If the playback URL expires, refresh the listing and select **重新读取**.

## Optional macOS video and audio setup

The media host is optional for text, images, and direct media files. The installer registers a copy in your Google Chrome user configuration so Chrome can start it on demand. The host downloads to a temporary folder, verifies the media with `ffprobe`, then streams the file back to the extension to save in the destination you chose. It exits when the task ends.

1. Install **Python 3.9+**, **Node.js 22+**, **FFmpeg** (including `ffprobe`), and **yt-dlp with its EJS component**. Install these executables in standard paths such as Homebrew's bin directory or `~/.local/bin`. The official yt-dlp executables already include EJS. If you use pip, install the `yt-dlp[default]` distribution. [yt-dlp installation and EJS instructions](https://github.com/yt-dlp/yt-dlp/wiki/EJS)
2. In `chrome://extensions`, copy the ID of **多平台素材归档**. In Terminal, go to the extracted repository and run the command below using your ID.

   ```sh
   python3 native/install_macos.py --extension-id YOUR_EXTENSION_ID
   ```

   The installer finds executables on `PATH`. If needed, pass an absolute path with `--downloader`, `--node`, `--ffmpeg`, or `--ffprobe`. Chrome must be able to start those executables, so keep them out of macOS-protected Desktop, Documents, and Downloads directories.
3. Reload the extension, open a supported video page, and click the toolbar icon again. **本机视频下载已连接** means the host is ready. Choose a destination, select **视频** or **音频**, and save.

If you move the unpacked extension and Chrome gives it a new ID, register that ID again. The installer preserves an existing registration for a different installation. After checking the existing entry, use `--replace` only if you want to switch it to this copy. Windows currently supports the browser-only workflow. [Chrome's native messaging reference](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-location)

## Troubleshooting

- **The preview is empty.** Open the original detail page and wait for the content to load. Expand the text or description and choose **重新读取**.
- **The extension says the local host is disconnected.** Check the extension ID, the installed tool paths, and that you're using the Chrome profile where you loaded the extension. Run the installer again after moving dependencies.
- **The page plays, but the video won't download.** The local host also needs network access to the site and its media servers. Private content, platform verification, and unavailable media can prevent a download. The host runs in the local user's environment without reading Chrome's account data. The current host saves one media file per request with a 256 MiB file limit.
- **Chrome won't accept the destination.** Select an existing writable folder and follow Chrome's folder permission prompt. You can select a different folder for each type.
- **The result says 部分.** Some selected items were saved. The result and JSON record identify the missing files.

## Privacy and license

The extension reads the page you select. It requests platform media permissions when they are needed. The media host receives the supported source URL and the requested media type locally. Final archives stay in the folders you choose.

The repository's code and documentation are available under the [MIT License](LICENSE). Third-party tools are installed separately under their own licenses.
