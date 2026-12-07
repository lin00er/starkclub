"""在有时限的独立进程本地识别图片/扫描PDF；不调用外部服务。"""
import json
import sys
from pathlib import Path


def recognize(path, pages):
    import numpy as np
    from PIL import Image, ImageOps
    from rapidocr_onnxruntime import RapidOCR
    Image.MAX_IMAGE_PIXELS = 20000000
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=2)
    results = []
    def read(image, number):
        if image.width*image.height>20000000:
            raise ValueError('图片像素过大')
        image = ImageOps.exif_transpose(image).convert('RGB')
        image.thumbnail((2400, 3200))
        lines, _ = engine(np.asarray(image))
        lines = lines or []
        return {'page':number, 'text':'\n'.join(str(line[1]) for line in lines),
                'method':'ocr', 'confidence':round(sum(float(line[2]) for line in lines)/len(lines), 3) if lines else 0}
    if Path(path).suffix.lower() == '.pdf':
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(path) as document:
            for number in pages[:8]:
                page = document[number-1]
                scale = min(2, 2400/max(page.get_size()))
                bitmap = page.render(scale=scale)
                image = bitmap.to_pil()
                try:
                    results.append(read(image, number))
                finally:
                    image.close(); bitmap.close(); page.close()
    else:
        with Image.open(path) as image:
            results.append(read(image, 1))
    return results


if __name__ == '__main__':
    # 路径和页码由内部调用方生成；错误只返回固定说明，不输出原文件或环境信息。
    try:
        result = recognize(sys.argv[1], json.loads(sys.argv[2]))
        sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode('utf-8'))
    except Exception:
        sys.stderr.write('本地OCR提取失败')
        raise SystemExit(1)
