# Third-party notices

Hand Tracker is licensed under the GNU AGPL v3.0 (see [LICENSE](LICENSE)). It includes, or is
adapted from, the following work under other licences, whose notices are kept here.

## depthai_hand_tracker

<https://github.com/geaxgx/depthai_hand_tracker>, by geaxgx. MIT licence.

- `oak/`: the Luxonis OAK camera tracking code (`HandTrackerEdge.py`, `HandTrackerBpfEdge.py`,
  `mediapipe_utils.py`, `FPS.py`, `template_manager_script_*.py`), copied from that repository
  (one unused import removed from `HandTrackerEdge.py` for NumPy 2, and a call added at the end
  of each pipeline for Hand Tracker's own additions). The camera models it uses are downloaded
  from the same repository during the OAK setup.
- Adapted from it: far-away hands (`far-hands.js`, after its Body Pre Focusing), the hand
  mouse's jitter filter and gesture actions (`pc-control.js`, after its `HandController` and
  mouse example), finger counting (Two, Three, Four), averaging handedness over a hand's
  track, and the real-size 3D view.

```
MIT License

Copyright (c) [2021] [geax]

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## YOLOv8 (OAK cameras' Find objects, and the app's object finder)

The object finder an OAK camera runs with *Find objects* on: YOLOv8 nano by Ultralytics
(`yolov8n.pt`, trained on COCO), trained further for this app on more pictures of animals
(animals10-11: two trainings' weights, half each; camera-trap collections shared on LILA BC,
<https://lila.science>, Open Images' photos, under CC BY 2.0, iNaturalist photos shared by their
photographers under CC0, CC BY or CC BY-NC, each listed with its photographer, licence and sighting in
`animals10-11-credits.csv.gz` on the sentry-models-5 release, and the user's own), under the
GNU Affero General Public License v3.0 (<https://github.com/ultralytics/ultralytics/blob/main/LICENSE>).
Hand Tracker's `scripts/yolo-blob.py` makes it into the camera's model (its last layer as
Luxonis's luxonis/tools make it for depthai, Apache License 2.0), compiled with Luxonis's
blobconverter. It isn't part of the app: the desktop app downloads it from this project's
oak-models-6 release, checked against its checksum, the first time *Find objects* is turned on.

The app's own object finder (Sentry mode's animals on cameras that don't find objects themselves)
runs the same model, as Ultralytics' own exporter makes it for ONNX (`animals10-11.onnx`, its kinds in
`models/kinds.js`), under the same licence. It isn't part of the apps either: they download it
from this project's sentry-models-5 release, checked against its checksum, the first time it's
wanted. ONNX Runtime Web runs it (below).

## SSDLite with MobileNetV3 (Sentry mode's second look)

Sentry mode's second look (`nightlook9.onnx`, on this project's sentry-models-6 release,
downloaded with a checksum the first time it's wanted) is torchvision's SSDLite320 with a
MobileNetV3-Large backbone, from its COCO weights, trained further for this app to find people
and animals in black-and-white pictures (from COCO, camera-trap collections shared on LILA BC,
Open Images, iNaturalist photos listed in the same `animals10-11-credits.csv.gz`, and this project's own). torchvision is by the PyTorch team under the BSD 3-Clause
licence (<https://github.com/pytorch/vision/blob/main/LICENSE>). ONNX Runtime Web runs it (below).

## YOLO11 and iNaturalist's photos (the plant namer, a beta)

The plant namer (`plants4.onnx` and its names, `plants4-names.json`, on this project's
plant-models-4 release, downloaded with a checksum the first time it's wanted) is YOLO11 small's
classifier by Ultralytics (`yolo11s-cls.pt`, from its ImageNet weights), under the GNU Affero
General Public License v3.0 (<https://github.com/ultralytics/ultralytics/blob/main/LICENSE>),
trained for this app on photos of 25,682 plants and fungi of North America shared on iNaturalist
(<https://www.inaturalist.org>) by their photographers under CC0, CC BY or CC BY-NC: each photo's
photographer, licence and sighting are listed in `plants4-credits.csv.gz` on the same release. The
species' scientific and common names, genera and families are iNaturalist's. Neither the photos
nor the model are part of the apps. ONNX Runtime Web runs it (below).

## The Recipe page's model

The Recipe page's model (`recipe1-eyes.onnx`, `recipe1-words.onnx` and its word pieces, `recipe1-pieces.txt`, on this
project's recipe-models-1 release, downloaded with a checksum the first time it's wanted) is OpenCLIP's ViT-B/32
(`vit_b_32-laion2b_e16`) by the OpenCLIP authors (<https://github.com/mlfoundations/open_clip>), Copyright (c) 2012-2021
Gabriel Ilharco, Mitchell Wortsman, Nicholas Carlini, Rohan Taori, Achal Dave, Vaishaal Shankar, John Miller, Hongseok
Namkoong, Hannaneh Hajishirzi, Ali Farhadi, Ludwig Schmidt, under the MIT License (the text is the one under ONNX Runtime
Web below). It was trained on LAION-2B (<https://laion.ai>), pictures on the web and their captions; none of them is in this
project. The word pieces, and the way `recipe-core.js` cuts words into them, are OpenAI's CLIP's
(<https://github.com/openai/CLIP>), Copyright (c) 2021 OpenAI, under the MIT License. Modified for this app: made ONNX, its
eyes in 8 bits and its words in 4 (`scripts/build-recipe-models.py`). ONNX Runtime Web runs it (below).

## Sign Reader's two networks, and the signing they learned from

Sign Reader's networks (`signs1.onnx`, `spelling1.onnx`, on this project's sign-models-1 release,
downloaded with a checksum the first time they're wanted) are by Hoyeol Sohn (hoyso48), rebuilt from
the published TensorFlow Lite files as ONNX with the same weights:

- the signs': 1st place in "Google - Isolated Sign Language Recognition" (Kaggle, 2023), from
  <https://huggingface.co/sign/kaggle-asl-signs-1st-place>, under the MIT License;
- the spelling's: 2nd place in "Google - American Sign Language Fingerspelling Recognition"
  (Kaggle, 2023), from <https://www.kaggle.com/code/hoyso48/2nd-place-solution-inference>, under the
  Apache License 2.0.

They were trained on Google's data for those contests, under CC BY 4.0
(<https://creativecommons.org/licenses/by/4.0/>): signs recorded for the PopSign ASL v1.0 dataset
(Georgia Institute of Technology and the Deaf Professional Arts Network,
<https://signdata.cc.gatech.edu>), and fingerspelling by Deaf signers, published since as FSboard
(<https://www.kaggle.com/datasets/googleai/fsboard>). How well Sign Reader reads was measured on
recordings from those two datasets' test sets; none of them, nor anything made from them, is in this
project. ONNX Runtime Web runs the networks (below).

Its sentences' model (`sentences1.onnx`, `sentences1.json`, on the same release) is T5-Efficient mini by
Google (<https://huggingface.co/google/t5-efficient-mini>, Apache License 2.0), modified: trained
further for this app on English sentences from Tatoeba (<https://tatoeba.org>), by its contributors,
under CC BY 2.0 FR (<https://creativecommons.org/licenses/by/2.0/fr/>), cut down to the word pieces
those use, and put into 8 bits as ONNX.

## Sign Reader's full translation

Sign Reader's full translation, an add-on (`translator1-*.bin`, on this project's sign-translator-1 release,
downloaded with a checksum when it's asked for), is SHuBERT's translator by Shester Gueuwou, Xiaodan Du, Greg
Shakhnarovich, Karen Livescu and Alexander H. Liu ("SHuBERT: Self-Supervised Sign Language Representation Learning
via Multi-Stream Cluster Prediction", ACL 2025; <https://github.com/ShesterG/SHuBERT>,
<https://huggingface.co/ShesterG/SHuBERT>), Copyright (c) its authors, under the MIT License (its pages name the
license without printing it; the text is the one under ONNX Runtime Web below). It's built on DINOv2 by Meta
(<https://github.com/facebookresearch/dinov2>) and ByT5 by Google (<https://github.com/google-research/byt5>), both
under the Apache License 2.0. Modified for this app: its picture networks have fewer layers and look at smaller
pictures, its other networks have fewer units, all of it was trained further (with a quarter of the original's
weights mixed back in), and it's in 8 bits as ONNX.
`sign-crops.js` cuts a picture up the way its authors' code does.

It was trained further on FLEURS-ASL by Garrett Tanzer, Google ("FLEURS-ASL: Including American Sign Language in
Massively Multilingual Multitask Evaluation"; <https://www.kaggle.com/datasets/googleai/fleurs-asl>): sentences signed
by five certified Deaf interpreters, under CC BY-SA 4.0 (<https://creativecommons.org/licenses/by-sa/4.0/>). So those
files are under CC BY-SA 4.0 as well. None of its videos, nor any picture cut out of them, is in this project.

## MediaPipe

MediaPipe Hands and MediaPipe Pose (`@mediapipe/hands`, `@mediapipe/pose`, installed from npm),
by Google, under the Apache License 2.0 (see each package's own licence file). The Chrome
extension's copy of MediaPipe Hands is modified: in `hands_solution_wasm_bin.js` and
`hands_solution_simd_wasm_bin.js`, three of Emscripten's embind functions (`createNamedFunction`,
`craftInvokerFunction`, `__emval_get_method_caller`) are replaced by `scripts/build-extension.js`
with equivalents that don't evaluate code from text, which Chrome extensions may not do.

Where a browser has no WebGL (which MediaPipe needs to take a picture), MediaPipe Hands' own palm
detection and hand landmark models (`palm_detection_full.tflite` / `_lite`, from its packed assets, and
`hand_landmark_full.tflite` / `_lite`), and for far-away hands MediaPipe Pose's (`pose_detection.tflite`,
from its packed assets, and `pose_landmark_lite.tflite`), are converted to ONNX models as they load
(`tflite-onnx.js`: the same weights, their float16 values made float32) and run by ONNX Runtime Web
(below), in MediaPipe Hands' and Pose's own steps (`hands-cpu-worker.js`).

A Kinect's bodies and Sign Reader use MediaPipe Tasks Vision (`@mediapipe/tasks-vision`, installed from npm) and
its pose and face landmarkers (`models/pose_landmarker_lite.task`, `models/face_landmarker.task`,
as published by Google), both by Google under the Apache License 2.0.

OAK cameras' 6-core hand models (`palm_detection_sh6.blob`, `hand_landmark_full_sh6.blob`,
`hand_landmark_lite_sh6.blob`, on this project's oak-models-1 release, downloaded with a checksum
the first time an OAK camera starts) are MediaPipe's palm detection (v0.8.5) and hand landmark
(v0.8.9) models by Google, under the Apache License 2.0, converted for the camera by
`scripts/build-oak-models.py`.

## ONNX Runtime Web

`onnxruntime-web` (installed from npm; its WebAssembly build: `ort.wasm.min.js`,
`ort-wasm-simd-threaded.mjs` and `.wasm`), by Microsoft, runs Sentry mode's object finder and second look,
the plant namer, Sign Reader's networks, and MediaPipe Hands' and Pose's models where there's no WebGL.
MIT licence.

```
MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## libfreenect and libfreenect2 (the Kinects' helpers)

The Kinect for Xbox 360's helper on Linux and the Mac (`kinect/kinect360-helper`, built by
`kinect/build-kinect360.sh`) has libfreenect 0.7.5 linked into it
(<https://github.com/OpenKinect/libfreenect>), and the Kinect for Xbox One's helper on Linux
(`kinect/kinect2-helper`, built by `kinect/build-linux.sh`) has libfreenect2 linked into it, at a
fixed commit with a small change of this project's (`kinect/libfreenect2.patch`)
(<https://github.com/OpenKinect/libfreenect2>). Both are by the OpenKinect Project, copyright (c)
2010 and (c) 2014 individual OpenKinect contributors (see each repository's CONTRIB file), and
offered under the Apache License 2.0 or the GNU General Public License 2.0; Hand Tracker uses them
under the Apache License 2.0 (<https://www.apache.org/licenses/LICENSE-2.0>).

## libusb

Both helpers have libusb 1.0 linked into them (<https://libusb.info>): on Linux the computer's own
static copy where it has one (Debian's and Ubuntu's `libusb-1.0-0-dev`), on the Mac v1.0.27, built
from its source by `kinect/build-kinect360.sh`. It's under the GNU Lesser General Public License
2.1 (<https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html>). The helpers' own source and the
scripts that build them are in `kinect/`, so either can be built again with a changed libusb.

## libjpeg-turbo (TurboJPEG)

Both helpers have libjpeg-turbo's TurboJPEG linked into them (<https://libjpeg-turbo.org>): on
Linux the computer's own static copy where it has one (`libturbojpeg0-dev`), on the Mac 3.0.4,
built from its source by `kinect/build-kinect360.sh`. This software is based in part on the work
of the Independent JPEG Group. TurboJPEG is under the Modified (3-clause) BSD License:

```
Copyright (C)2009-2023 D. R. Commander.  All Rights Reserved.
Copyright (C)2015 Viktor Szathmáry.  All Rights Reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

- Redistributions of source code must retain the above copyright notice,
  this list of conditions and the following disclaimer.
- Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.
- Neither the name of the libjpeg-turbo Project nor the names of its
  contributors may be used to endorse or promote products derived from this
  software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS",
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT HOLDERS OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```

## GLFW

The Kinect for Xbox One's helper on Linux has GLFW 3.4 linked into it, for libfreenect2's depth
worked out with the graphics chip (<https://www.glfw.org>), built from its source by
`kinect/build-linux.sh`. zlib licence:

```
Copyright (c) 2002-2006 Marcus Geelnard

Copyright (c) 2006-2019 Camilla Löwy

This software is provided 'as-is', without any express or implied
warranty. In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would
   be appreciated but is not required.

2. Altered source versions must be plainly marked as such, and must not
   be misrepresented as being the original software.

3. This notice may not be removed or altered from any source
   distribution.
```

## Google Play's badge

`google-play-badge.png` is Google's "Get it on Google Play" badge, unchanged, shown on the website and in the README under
[Google's rules for it](https://partnermarketinghub.withgoogle.com/brands/google-play/google-play/lockups-icons-badges/).
Hand Tracker's licence doesn't cover it. Google Play and the Google Play logo are trademarks of Google LLC.

## Microsoft's Kinect software (not included)

None of Microsoft's Kinect software is part of Hand Tracker. On Windows the Kinects' helpers
(`kinect/KinectHelper.cs`, `kinect/Kinect360Helper.cs`) use Microsoft's Kinect for Windows
Runtime 2.0 or 1.8, which the person installs from Microsoft. On Linux and the Mac, a Kinect for
Xbox 360's audio firmware (Microsoft's `audios.bin`) is the person's own copy, chosen under its ⚙;
libfreenect's `src/fwfetcher.py` can take it out of Microsoft's Xbox 360 system update.
