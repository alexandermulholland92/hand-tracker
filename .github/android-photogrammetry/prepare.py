"""Changes COLMAP 3.11.1's and OpenMVS 2.4.0's sources need to be built for Android phones
(.github/workflows/android-photogrammetry.yml):
    python3 prepare.py colmap <COLMAP's source folder>
    python3 prepare.py openmvs <OpenMVS's source folder>
Each change is made only where its text is found as expected (else this stops, saying which).
"""
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent


def change(path, before, after):
    text = path.read_text(encoding="utf-8")
    if after in text:
        return
    if before not in text:
        sys.exit(f"{path}: not found: {before!r}")
    path.write_text(text.replace(before, after, 1), encoding="utf-8")


def colmap(src):
    # OpenGL and GLEW are looked for even without the graphical UI (none on a phone): only with OpenGL on.
    deps = src / "cmake" / "FindDependencies.cmake"
    change(deps, "find_package(OpenGL ${COLMAP_FIND_TYPE})",
           "if(OPENGL_ENABLED)\nfind_package(OpenGL ${COLMAP_FIND_TYPE})\nendif()")
    change(deps, "find_package(Glew ${COLMAP_FIND_TYPE})",
           "if(OPENGL_ENABLED)\nfind_package(Glew ${COLMAP_FIND_TYPE})\nendif()")
    # FLANN as vcpkg builds it, static: libflann_cpp_s.a (COLMAP looks for libflann only), and the LZ4 it uses after it
    flann = src / "cmake" / "FindFLANN.cmake"
    change(flann, "    NAMES\n    flann\n    PATHS", "    NAMES\n    flann\n    flann_cpp_s\n    flann_cpp\n    PATHS")
    change(flann, "target_link_libraries(\n    flann INTERFACE ${FLANN_LIBRARIES})",
           "find_library(FLANN_LZ4_LIBRARY NAMES lz4)\ntarget_link_libraries(\n    flann INTERFACE ${FLANN_LIBRARIES} ${FLANN_LZ4_LIBRARY})")
    # Eigen 5 (vcpkg's) has no nonZeros() on a dense vector; Eigen 3.4's gave its size, kept so
    change(src / "src" / "colmap" / "estimators" / "covariance.cc", "const int rank = D_dense.nonZeros();",
           "const int rank = static_cast<int>(D_dense.size());")
    # (PoissonRecon's timer: Windows' header only on Windows)
    change(src / "src" / "thirdparty" / "PoissonRecon" / "MyTime.h", "#include <sys/timeb.h>\n",
           "#ifdef _WIN32\n#include <sys/timeb.h>\n#endif\n")
    # (assert() used without its header: the NDK's other headers don't bring it in)
    change(src / "src" / "colmap" / "sfm" / "observation_manager.cc", '#include "colmap/util/misc.h"\n',
           '#include "colmap/util/misc.h"\n\n#include <cassert>\n')


def openmvs(src):
    # The four tools a model is built with as one program (openmvs <tool> <its arguments>), each tool's own main
    # renamed: the libraries they share (OpenCV, CGAL, Boost, OpenMVS's own) once instead of four times.
    apps = src / "apps"
    (apps / "openmvs_main.cpp").write_text((HERE / "openmvs_main.cpp").read_text(encoding="utf-8"), encoding="utf-8")
    cmake = apps / "CMakeLists.txt"
    text = cmake.read_text(encoding="utf-8")
    if "openmvs_main.cpp" not in text:
        text += """
# (Hand Tracker's phones: the four tools a model is built with as one program, .github/android-photogrammetry)
add_executable(openmvs openmvs_main.cpp InterfaceCOLMAP/InterfaceCOLMAP.cpp DensifyPointCloud/DensifyPointCloud.cpp
	ReconstructMesh/ReconstructMesh.cpp TextureMesh/TextureMesh.cpp)
foreach(tool InterfaceCOLMAP DensifyPointCloud ReconstructMesh TextureMesh)
	set_source_files_properties(${tool}/${tool}.cpp PROPERTIES COMPILE_DEFINITIONS main=${tool}_main)
endforeach()
target_link_libraries(openmvs PRIVATE MVS)
# (its parts on 16 KB pages, for 64-bit phones that have them: said here, as OpenMVS's Utils.cmake sets
# CMAKE_EXE_LINKER_FLAGS afresh with Clang, and what the workflow gives there is lost)
if(ANDROID_ABI STREQUAL "arm64-v8a")
  target_link_options(openmvs PRIVATE -Wl,-z,max-page-size=16384)
endif()
"""
        cmake.write_text(text, encoding="utf-8")
    # The compiler's version is read from its --version text: the NDK's starts "Android (13691557, ...) clang version
    # 19.0.1", and an unescaped "." took 13691557 for a version and stopped CMake; with the dots escaped, 19.0.1 is found.
    utils = src / "build" / "Utils.cmake"
    # (CMake's "\\." is the regular expression's \.)
    change(utils, 'string(REGEX MATCH "[0-9]+.[0-9]+.[0-9]+" CMAKE_GCC_REGEX_VERSION',
           r'string(REGEX MATCH "[0-9]+\\.[0-9]+\\.[0-9]+" CMAKE_GCC_REGEX_VERSION')
    change(utils, 'string(REGEX MATCH "[0-9]+.[0-9]+" CMAKE_GCC_REGEX_VERSION',
           r'string(REGEX MATCH "[0-9]+\\.[0-9]+" CMAKE_GCC_REGEX_VERSION')
    # JPEG XL (libjxl) is required through pkg-config; a model is built from JPEGs and PNGs, so it's left out
    change(src / "libs" / "IO" / "CMakeLists.txt", "pkg_check_modules_fullpath_libs(JPEGXL libjxl)\n",
           "# (Hand Tracker's phones: no JPEG XL)\n")
    # The console log marks itself open by stepping a FILE pointer on from NULL: Android's FILE is opaque, so it can't
    # be stepped; stdin (or NULL) says the same
    log = src / "libs" / "Common" / "Log.cpp"
    change(log, "\t++m_fileIn;\n", "\tm_fileIn = stdin;\n")
    change(log, "\t--m_fileIn;\n", "\tm_fileIn = NULL;\n")
    # Android's <sys/types.h> has its own uint_t (unsigned int); OpenMVS's (64 bits on a 64-bit phone) named outright
    change(src / "libs" / "Common" / "EventQueue.cpp", "\nuint_t EventQueue::GetSize() const", "\nSEACAVE::uint_t EventQueue::GetSize() const")


if __name__ == "__main__":
    what, folder = sys.argv[1], pathlib.Path(sys.argv[2]).resolve()
    {"colmap": colmap, "openmvs": openmvs}[what](folder)
    print(f"{what}: ready in {folder}")
