#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SuperStarOff - Star Removal Core Module
Using PyTorch TorchScript

Supports:
- 16-bit / 8-bit TIFF, PNG, JPG
- Apple Silicon MPS / NVIDIA CUDA / CPU
- ICC color profile preservation
- Windows / macOS / Linux cross-platform
"""

import os
import sys
import json
import torch
import numpy as np
import tifffile as tiff
from PIL import Image
from pathlib import Path


class StarRemover:
    """Star Removal Processor - Core Class"""

    def __init__(self, model_path=None, device='auto', stride=256, window_size=512, progress_file=None):
        """
        Initialize

        Args:
            model_path: Model file path (auto-find by default)
            device: 'auto', 'cpu', 'mps' or 'cuda'
            stride: Processing stride (default 256)
            window_size: Window size (default 512, fixed)
            progress_file: Path to write JSON progress updates (for Photoshop plugin)
        """
        self.device = self._get_device(device)
        self.window_size = window_size
        self.stride = stride
        self.model_path = self._find_model(model_path)
        self.model = None
        self.progress_file = progress_file
        self._cancel_file = (progress_file + ".cancel") if progress_file else None

    def _write_progress(self, phase, current, total, **kwargs):
        """Write progress state to JSON file for JSX polling."""
        if not self.progress_file:
            return
        data = {"phase": phase, "current": current, "total": total}
        data.update(kwargs)
        try:
            with open(self.progress_file, 'w', encoding='utf-8') as f:
                json.dump(data, f)
        except Exception:
            pass

    def _is_cancelled(self):
        """Check if JSX has requested cancellation."""
        return self._cancel_file and os.path.exists(self._cancel_file)

    def _get_install_directories(self):
        """Get platform-specific installation directories"""
        dirs = []

        if sys.platform == "win32":
            # Windows installation directories
            program_files = os.environ.get("PROGRAMFILES", "C:\\Program Files")
            program_files_x86 = os.environ.get("PROGRAMFILES(X86)", "C:\\Program Files (x86)")
            local_appdata = os.environ.get("LOCALAPPDATA", "")

            dirs.append(Path(program_files_x86) / "SuperStarOff")
            dirs.append(Path(program_files) / "SuperStarOff")
            if local_appdata:
                dirs.append(Path(local_appdata) / "SuperStarOff")
            dirs.append(Path("C:\\SuperStarOff"))
        elif sys.platform == "darwin":
            # macOS installation directories
            dirs.append(Path("/usr/local/SuperStarOff"))
            dirs.append(Path.home() / "Library" / "Application Support" / "SuperStarOff")
        else:
            # Linux installation directories
            dirs.append(Path("/usr/local/SuperStarOff"))
            dirs.append(Path.home() / ".local" / "share" / "SuperStarOff")

        return dirs

    def _find_model(self, model_path):
        """Find model file"""
        if model_path is not None:
            path = Path(model_path)
            if path.exists():
                return path
            raise FileNotFoundError(f"Model file not found: {model_path}")

        # Auto-find model
        if getattr(sys, 'frozen', False):
            # PyInstaller packaged
            base_path = Path(sys._MEIPASS)
            model_file = base_path / "models" / "SuperStarOff2025.pt"
            if model_file.exists():
                return model_file

        # Development environment
        current_dir = Path(__file__).parent

        # Try multiple path structures
        possible_bases = [
            current_dir.parent,  # src/../models
            current_dir,  # src/models (unlikely)
        ]

        # Add platform-specific installation directories
        possible_bases.extend(self._get_install_directories())

        for base in possible_bases:
            model_file = base / "models" / "SuperStarOff2025.pt"
            if model_file.exists():
                return model_file

        # Default path (for error message)
        default_path = current_dir.parent / "models" / "SuperStarOff2025.pt"
        raise FileNotFoundError(f"Model file not found: {default_path}")

    def _get_device(self, device_preference):
        """Select best compute device"""
        if device_preference == 'auto':
            if torch.backends.mps.is_available():
                print("Using Apple Silicon GPU (MPS)")
                return torch.device('mps')
            elif torch.cuda.is_available():
                print("Using NVIDIA GPU (CUDA)")
                return torch.device('cuda')
            else:
                print("Using CPU")
                return torch.device('cpu')
        elif device_preference == 'cuda' and torch.cuda.is_available():
            return torch.device('cuda')
        elif device_preference == 'mps' and torch.backends.mps.is_available():
            return torch.device('mps')
        else:
            return torch.device('cpu')

    def load_model(self):
        """Load model (supports encrypted models)"""
        if not self.model_path.exists():
            raise FileNotFoundError(f"Model file not found: {self.model_path}")

        print(f"Loading model: {self.model_path.name}")
        self._write_progress("loading", 0, 100)

        # Try decryption loading
        try:
            from core_utils import ModelCrypto

            print("Decrypting model...")
            buffer = ModelCrypto.decrypt_to_memory(str(self.model_path))

            if buffer is None:
                raise RuntimeError("Model decryption failed")

            self.model = torch.jit.load(buffer, map_location=self.device)
            print("Model loaded successfully")

        except ImportError:
            # No encryption module, try direct loading (for unencrypted models)
            print("Warning: Encryption module not available, trying direct load")
            self.model = torch.jit.load(str(self.model_path), map_location=self.device)
        except Exception as e:
            self._write_progress("error", 0, 100, message=str(e))
            raise RuntimeError(f"Model loading failed: {e}")

        self.model.eval()
        print(f"Model ready (device: {self.device})")
        self._write_progress("loaded", 5, 100, device=str(self.device))

    def predict(self, image):
        """
        Process single image tile

        Args:
            image: numpy array (H, W, C), range [0, 1]

        Returns:
            Starless image: numpy array (H, W, C), range [0, 1]
        """
        if self.model is None:
            self.load_model()

        # Convert to tensor: (H, W, C) -> (1, C, H, W)
        tensor = torch.from_numpy(image).float()
        tensor = tensor.permute(2, 0, 1).unsqueeze(0).to(self.device)

        # Inference
        with torch.no_grad():
            output = self.model(tensor)

        # Convert back to numpy: (1, C, H, W) -> (H, W, C)
        output = output.squeeze(0).cpu().detach().numpy()
        output = np.transpose(output, (1, 2, 0))
        output = np.clip(output, 0, 1)

        return output

    def _predict_batch(self, tiles):
        """Process a batch of tiles: numpy (B, H, W, C) in [0, 1] -> same shape"""
        tensor = torch.from_numpy(tiles).permute(0, 3, 1, 2).to(self.device)
        with torch.no_grad():
            output = self.model(tensor)
        output = output.permute(0, 2, 3, 1).cpu().numpy()
        return np.clip(output, 0, 1)

    def _batch_size(self):
        """GPU 一次推理多个区块以提速；CPU 上批量几乎没有收益，保持逐个处理"""
        return 8 if self.device.type in ('mps', 'cuda') else 1

    def transform(self, input_path, output_path, stride=None, stars_output_path=None):
        """
        Process image file

        Args:
            input_path: Input image path
            output_path: Output image path
            stride: Processing stride (optional, overrides default)
            stars_output_path: Optional path for the extracted stars image
                (original - starless). Meant to be recombined over the
                starless image with Linear Dodge (Add).
        """
        if stride is not None:
            self.stride = stride

        if self.model is None:
            self.load_model()

        # Load image
        image, input_dtype, color_profile, was_grayscale = self._load_image(input_path)

        # Tiled processing
        print(f"Processing (window={self.window_size}, stride={self.stride})...")
        starless = self._process_with_tiling(image)

        # 星点 = 原图 - 去星图（截断到 0）。直接在全精度原图上计算，
        # 不再由 Photoshop 用「差值 + 盖印可见图层」合成——那样会把文档里
        # 其他可见图层一并混进星点图层。
        # 原图此后不再使用，就地计算以省下一整份图像内存
        stars = None
        if stars_output_path:
            stars = np.subtract(image, starless, out=image)
            np.clip(stars, 0, 1, out=stars)
        del image

        # Restore grayscale
        if was_grayscale:
            starless = starless[:, :, 0]
            if stars is not None:
                stars = stars[:, :, 0]

        # Save result
        self._write_progress("saving", 99, 100)
        self._save_image(output_path, starless, input_dtype, color_profile)
        if stars is not None:
            self._save_image(stars_output_path, stars, input_dtype, color_profile)
        self._write_progress("done", 100, 100)
        print("Done!")

    def _load_image(self, input_path):
        """Load image, returns (image, dtype, color_profile, was_grayscale)"""
        print(f"Loading image: {input_path}")
        input_path_lower = str(input_path).lower()
        color_profile = None

        if input_path_lower.endswith(('.tif', '.tiff')):
            data = tiff.imread(input_path)

            # Handle multi-layer TIFF
            if len(data.shape) > 3:
                print(f"TIFF has {data.shape[0]} layers, using first layer")
                data = data[0]

            # Extract ICC profile
            try:
                pil_image = Image.open(input_path)
                color_profile = pil_image.info.get('icc_profile')
                if color_profile:
                    print(f"Detected embedded ICC color profile ({len(color_profile)} bytes)")
            except:
                pass
        else:
            pil_image = Image.open(input_path)
            color_profile = pil_image.info.get('icc_profile')
            if color_profile:
                print(f"Detected embedded ICC color profile ({len(color_profile)} bytes)")
            data = np.array(pil_image)

        input_dtype = data.dtype
        print(f"Input format: {input_dtype}, size: {data.shape}")

        # Normalize to [0, 1]
        # 直接按 float32 计算：data / 65535.0 会先产生 float64 中间数组，
        # 3600 万像素的图仅此一步就多占约 870MB
        if input_dtype == np.uint16:
            image = np.multiply(data, np.float32(1 / 65535.0), dtype=np.float32)
        elif input_dtype == np.uint8:
            image = np.multiply(data, np.float32(1 / 255.0), dtype=np.float32)
        else:
            raise ValueError(f'Unsupported image format: {input_dtype}')

        # Handle grayscale
        was_grayscale = False
        if len(image.shape) == 2:
            image = np.stack([image] * 3, axis=-1)
            was_grayscale = True

        # Remove alpha channel
        if image.shape[2] == 4:
            print("Removing alpha channel")
            image = image[:, :, :3]

        return image, input_dtype, color_profile, was_grayscale

    def _save_image(self, output_path, data, input_dtype, color_profile):
        """Save processed image, keeping the input bit depth and ICC profile"""
        print(f"Saving result: {output_path}")
        output_path_lower = str(output_path).lower()

        # Denormalize（四舍五入而非截断，避免整体偏暗半个色阶）
        if input_dtype == np.uint8:
            output_data = np.rint(data * 255).astype(np.uint8)
        else:
            output_data = np.rint(data * 65535).astype(np.uint16)

        if output_path_lower.endswith(('.tif', '.tiff')):
            # TIFF 一律由 tifffile 直接写入并嵌入 ICC。
            # 切勿再用 Pillow 重新打开保存来补写 ICC：Pillow 读取 16 位 RGB
            # TIFF 时会转换为 8 位，结果会被悄悄降成 8 位（v1.1.0~v1.1.3 的问题）。
            if color_profile:
                print("Embedding original ICC color profile")
            tiff.imwrite(
                output_path,
                output_data,
                photometric='rgb' if output_data.ndim == 3 else 'minisblack',
                iccprofile=color_profile,
            )
        else:
            # PNG/JPEG（仅支持 8 位）
            output_image = Image.fromarray(output_data)
            if color_profile:
                print("Embedding original ICC color profile")
                output_image.save(output_path, icc_profile=color_profile)
            else:
                output_image.save(output_path)

    def _process_with_tiling(self, image):
        """Process large image using sliding window"""
        h, w, c = image.shape
        stride, win = self.stride, self.window_size
        offset = (win - stride) // 2

        # Tile grid（与旧实现一致：总会多出一行/列区块覆盖边缘）
        ith = h // stride + 1
        itw = w // stride + 1
        dh = ith * stride - h
        dw = itw * stride - w

        # 补边：右/下补原图末尾 dh/dw 行列，再四周各补 offset 行列。
        # 补边规则与旧版的多次 np.concatenate 逐像素一致，但用索引一次取出，
        # 避免多份整图大小的中间数组（旧版峰值内存约为原图 float 数据的 10 倍）。
        def pad_index(n, d):
            idx = np.concatenate((np.arange(n), np.arange(n - d, n)))
            return np.concatenate((idx[:offset], idx, idx[len(idx) - offset:]))

        padded = image[np.ix_(pad_index(h, dh), pad_index(w, dw))]

        # 输出只保留每个区块的中心区域，直接按最终尺寸分配，无需整图 deepcopy
        output = np.empty((ith * stride, itw * stride, c), dtype=np.float32)

        total_tiles = ith * itw
        batch_size = self._batch_size()
        print(f"Total {ith}x{itw} = {total_tiles} tiles (batch={batch_size})...")
        self._write_progress("processing", 0, total_tiles)

        positions = [(i, j) for i in range(ith) for j in range(itw)]
        for start in range(0, total_tiles, batch_size):
            # Check for cancellation before each batch
            if self._is_cancelled():
                self._write_progress("error", 0, total_tiles, message="用户取消了处理")
                raise RuntimeError("Processing cancelled by user")

            batch = positions[start:start + batch_size]
            tiles = np.stack([
                padded[i * stride:i * stride + win, j * stride:j * stride + win, :]
                for i, j in batch
            ])
            results = self._predict_batch(tiles)

            # 只取中心区域写回，避开区块边缘的伪影
            for (i, j), result in zip(batch, results):
                output[i * stride:(i + 1) * stride, j * stride:(j + 1) * stride, :] = \
                    result[offset:offset + stride, offset:offset + stride, :]

            current = start + len(batch)
            self._write_progress("processing", current, total_tiles)
            if current // 10 != (current - len(batch)) // 10:
                print(f"  Processed {current}/{total_tiles} tiles")

        return output[:h, :w, :]


# Backward compatible aliases
StarNetV2 = StarRemover
SuperStarOff = StarRemover


def test():
    """Test function"""
    processor = StarRemover()
    processor.load_model()

    # Test random image
    test_img = np.random.rand(512, 512, 3).astype(np.float32)
    result = processor.predict(test_img)

    print(f"Input size: {test_img.shape}")
    print(f"Output size: {result.shape}")
    print("Test passed!")


if __name__ == "__main__":
    test()