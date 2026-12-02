"""Lets a script edit its copy of a skill's file.

Skill files are installed read-only under ~/.ext, and shutil copies the mode
with the file, so a script that copies a template in order to edit it cannot
write the copy. This adds the owner's write bit to a copy that leaves ~/.ext;
the installed file keeps its mode. Loaded at start-up by
werft_skill_copies.pth.
"""

import os
import shutil
import stat


def _writable_copies(copy):
    def wrapper(src, dst, *, follow_symlinks=True):
        copy(src, dst, follow_symlinks=follow_symlinks)
        # Whatever goes wrong from here leaves the copy as shutil made it.
        try:
            skills = os.path.realpath(os.path.expanduser("~/.ext")) + os.sep
            if (
                os.path.realpath(os.fsdecode(src)).startswith(skills)
                and not os.path.realpath(os.fsdecode(dst)).startswith(skills)
                and not os.path.islink(dst)
            ):
                os.chmod(dst, stat.S_IMODE(os.stat(dst).st_mode) | stat.S_IWUSR)
        except Exception:
            pass

    return wrapper


# copy() and copytree()'s files and directories all set modes through these two.
shutil.copymode = _writable_copies(shutil.copymode)
shutil.copystat = _writable_copies(shutil.copystat)
